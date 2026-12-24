package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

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
		var hit int
		r := s.db.WithContext(ctx).Table("canvas.document").
			Select("1").
			Where("id = ? AND project_id = ? AND NOT is_delete", id, project).
			Limit(1).
			Scan(&hit)
		return r.RowsAffected > 0, r.Error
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
		if err := tx.Table("canvas.project_registration").
			Select("canvas_id").
			Where("project_id = ? AND scope_id = ? AND org_id = ? AND state = ?", b.SourceProjectID, in.ScopeID, b.OrgID, "created").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Row().Scan(&source); err != nil {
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
			var hit int
			ex := tx.Table("canvas.project_copy_snapshot").Select("1").Where("id = ?", in.Snapshot.ID).Limit(1).Scan(&hit)
			if ex.Error != nil {
				return ex.Error
			}
			if ex.RowsAffected > 0 {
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
			if err := tx.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "project_id"}},
				DoNothing: true,
			}).Create(&projectRegistrationRow{
				ProjectID:   b.TargetProjectID,
				OperationID: b.JobID,
				CanvasID:    main.ID,
				OrgID:       b.OrgID,
				ScopeID:     in.ScopeID,
				Name:        main.Name,
				State:       app.ProjectRegistered,
			}).Error; err != nil {
				return err
			}
			var hit int
			m := tx.Table("canvas.project_registration").
				Select("1").
				Where("project_id = ? AND operation_id = ? AND canvas_id = ? AND org_id = ? AND scope_id = ? AND state = ?",
					b.TargetProjectID, b.JobID, main.ID, b.OrgID, in.ScopeID, "created").
				Limit(1).
				Scan(&hit)
			if m.Error != nil {
				return m.Error
			}
			if m.RowsAffected == 0 {
				return graph.ErrInvalidProjectCopy
			}
			out.Receipt, err = persistCopiedDocuments(tx, identity.Principal{ID: in.ActorID, OrgID: b.OrgID, ScopeID: in.ScopeID}, b, in.Snapshot, copied, digest)
			return err
		case "cleanup":
			if err := cleanupFrozenCanvases(tx, b, in.Snapshot); err != nil {
				return err
			}
			return tx.Table("canvas.project_registration").
				Where("project_id = ? AND operation_id = ? AND org_id = ? AND scope_id = ?",
					b.TargetProjectID, b.JobID, b.OrgID, in.ScopeID).
				Update("state", "aborted").Error
		default:
			return graph.ErrInvalidProjectCopy
		}
	})
	return out, err
}
