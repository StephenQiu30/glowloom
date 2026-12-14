package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CopyOwner accepts only immutable, workspace-authorized project copy jobs.
type CopyOwner interface {
	CopyCall(context.Context, string, CopyIntent) (CopyData, error)
	ReadDocumentBinding(context.Context, uuid.UUID) (app.Location, error)
}

// CopyIntent names the authorized owner operation and its frozen input.
type CopyIntent struct {
	Binding          app.ProjectCopyBinding
	Snapshot         app.ProjectCopySnapshot
	ActorID, ScopeID uuid.UUID
	Assets           map[uuid.UUID]uuid.UUID
}

// CopyData carries native projections to Backend for media and subject checks.
type CopyData struct {
	Documents   []graph.Document
	Assets      map[uuid.UUID]uuid.UUID
	Snapshot    app.ProjectCopySnapshot
	Receipt     app.ProjectCopyReceipt
	Proof       app.ProjectCopyPrimaryProof
	ContentHash string
}

// WithCopyOwner keeps business authorization in the workspace transaction.
func (s *ProjectCopyStore) WithCopyOwner(owner CopyOwner) *ProjectCopyStore {
	s.owner = owner
	return s
}

// VerifyIndependentPrimary verifies the mapped document before publishing the project.
func (s *ProjectCopyStore) VerifyIndependentPrimary(ctx context.Context, project, id uuid.UUID) (bool, error) {
	if s.owner == nil {
		var found bool
		err := s.db.WithContext(ctx).Raw("SELECT EXISTS(SELECT 1 FROM canvas.document WHERE id=? AND project_id=? AND NOT is_delete)", id, project).Scan(&found).Error
		return found, err
	}
	loc, err := s.owner.ReadDocumentBinding(ctx, id)
	if err != nil {
		return false, err
	}
	if loc.ProjectID != project || loc.CanvasID != id {
		return false, graph.ErrInvalidProjectCopy
	}
	return true, nil
}

// ExecuteCopy rechecks the source hash at freeze and the immutable manifest at
// materialization. The target registration, graph and receipt commit together.
func (s *Store) ExecuteCopy(ctx context.Context, action string, in CopyIntent) (CopyData, error) {
	var out CopyData
	b := in.Binding
	if b.Validate() != nil || action != "inspect" && (in.ActorID == uuid.Nil || in.ScopeID == uuid.Nil) {
		return out, graph.ErrInvalidProjectCopy
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lifecycleLock(tx, "project-copy/"+b.JobID.String(), false); err != nil {
			return err
		}
		if action == "inspect" {
			proof, err := NewProjectCopyStore(tx, nil, nil).InspectPrimary(ctx, b, in.Snapshot)
			out.Proof = proof
			return err
		}
		var source uuid.UUID
		if err := tx.Raw(`SELECT canvas_id FROM canvas.project_registration WHERE project_id=? AND scope_id=? AND org_id=? AND state='created' FOR SHARE`, b.SourceProjectID, in.ScopeID, b.OrgID).Row().Scan(&source); err != nil {
			return err
		}
		switch action {
		case "preview", "freeze":
			docs, err := readCopyDocuments(tx, b)
			if err != nil {
				return err
			}
			if action == "preview" {
				out.Documents = docs
				return nil
			}
			body, err := json.Marshal(docs)
			if err != nil {
				return err
			}
			mapping, err := json.Marshal(in.Assets)
			if err != nil {
				return err
			}
			hash := sha256.Sum256(append(append(body, '\n'), mapping...))
			if in.Snapshot.ID != uuid.NewSHA1(b.JobID, []byte("canvas-snapshot")) || hex.EncodeToString(hash[:]) != in.Snapshot.ManifestSHA256 || len(docs) != in.Snapshot.Documents {
				return graph.ErrInvalidProjectCopy
			}
			var existing bool
			if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM canvas.project_copy_snapshot WHERE id=?)", in.Snapshot.ID).Scan(&existing).Error; err != nil {
				return err
			}
			if existing {
				if _, err := readFrozenCanvases(tx, b, in.Snapshot); err != nil {
					return err
				}
				out.Snapshot = in.Snapshot
				return nil
			}
			out.Snapshot, err = saveCopySnapshot(tx, b, in.Snapshot, body, mapping)
			return err
		case "read_frozen":
			data, err := readFrozenCanvases(tx, b, in.Snapshot)
			out = data
			return err
		case "copy":
			data, err := readFrozenCanvases(tx, b, in.Snapshot)
			if err != nil {
				return err
			}
			copied, digest, err := app.PrepareProjectCopy(b, data.Documents, data.Assets)
			if err != nil {
				return err
			}
			var main graph.Document
			var assets []uuid.UUID
			for i, doc := range data.Documents {
				if doc.ID == source {
					main = copied[i].Document
				}
				ids, err := RetainedMediaIDs(app.Snapshot(copied[i].Document))
				if err != nil {
					return err
				}
				assets = append(assets, ids...)
			}
			if main.ID == uuid.Nil || main.ProjectID != b.TargetProjectID {
				return graph.ErrInvalidProjectCopy
			}
			if err := FenceAssetReferences(tx, assets); err != nil {
				return err
			}
			if err := tx.Exec(`INSERT INTO canvas.project_registration(project_id,operation_id,canvas_id,org_id,scope_id,name,state) VALUES(?,?,?,?,?,?,'created') ON CONFLICT(project_id) DO NOTHING`, b.TargetProjectID, b.JobID, main.ID, b.OrgID, in.ScopeID, main.Name).Error; err != nil {
				return err
			}
			var matches bool
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.project_registration WHERE project_id=? AND operation_id=? AND canvas_id=? AND org_id=? AND scope_id=? AND state='created')`, b.TargetProjectID, b.JobID, main.ID, b.OrgID, in.ScopeID).Scan(&matches).Error; err != nil {
				return err
			}
			if !matches {
				return graph.ErrInvalidProjectCopy
			}
			out.Receipt, err = persistCopiedDocuments(tx, identity.Principal{ID: in.ActorID, OrgID: b.OrgID, ScopeID: in.ScopeID}, b, in.Snapshot, copied, digest)
			return err
		case "cleanup":
			if err := cleanupFrozenCanvases(tx, b, in.Snapshot); err != nil {
				return err
			}
			return tx.Exec(`UPDATE canvas.project_registration SET state='aborted' WHERE project_id=? AND operation_id=? AND org_id=? AND scope_id=?`, b.TargetProjectID, b.JobID, b.OrgID, in.ScopeID).Error
		default:
			return graph.ErrInvalidProjectCopy
		}
	})
	return out, err
}
