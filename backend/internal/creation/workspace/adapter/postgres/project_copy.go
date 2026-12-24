package postgres

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ProjectCopyOwnersFactory binds all copy owners to the same admission/fenced transaction.
type ProjectCopyOwnersFactory func(*gorm.DB) application.ProjectCopyOwners

// ProjectCopyScriptOwnerFactory rebinds the owning module to the exact trusted phase.
type ProjectCopyScriptOwnerFactory func(*gorm.DB, application.ProjectCopyAuthority) application.ProjectCopyScriptOwner

// ProjectCopyBibleOwnerFactory binds own content to the exact media snapshot and phase.
type ProjectCopyBibleOwnerFactory func(*gorm.DB, application.ProjectCopyAuthority, mediaapp.ProjectCopySnapshot) application.ProjectCopyBibleOwner

// ProjectCopyStore owns one concrete project's admission, worker fence and publication.
type ProjectCopyStore struct {
	db         *gorm.DB
	requests   RequestScopeFactory
	workers    WorkerScopeFactory
	work       ProjectWorkFactory
	owners     ProjectCopyOwnersFactory
	script     ProjectCopyScriptOwnerFactory
	withScript bool
	bible      ProjectCopyBibleOwnerFactory
	withBible  bool
}

// NewProjectCopyStore injects persistence, work admission and the actual owner ports.
func NewProjectCopyStore(db *gorm.DB, work ProjectWorkFactory, owners ProjectCopyOwnersFactory) *ProjectCopyStore {
	return &ProjectCopyStore{db: db, work: work, owners: owners}
}

// NewProjectCopyStoreWithScript requires the actual historical owner for new admission.
// Existing permanently admitted nil-script jobs retain their original scope.
func NewProjectCopyStoreWithScript(db *gorm.DB, work ProjectWorkFactory, owners ProjectCopyOwnersFactory, script ProjectCopyScriptOwnerFactory) *ProjectCopyStore {
	return &ProjectCopyStore{db: db, work: work, owners: owners, script: script, withScript: true}
}

// NewProjectCopyStoreWithBible requires both complete content owners for new admission.
func NewProjectCopyStoreWithBible(db *gorm.DB, work ProjectWorkFactory, owners ProjectCopyOwnersFactory, script ProjectCopyScriptOwnerFactory, bible ProjectCopyBibleOwnerFactory) *ProjectCopyStore {
	return &ProjectCopyStore{db: db, work: work, owners: owners, script: script, withScript: true, bible: bible, withBible: true}
}

type copyWorkspaceSnapshot struct {
	SourceProjectID uuid.UUID
	SourceRevision  int64
	Target          domain.Project
	DefaultModels   map[string]string
	AIGCMarkStyle   json.RawMessage
	Presets         []domain.StylePreset
	Placement       *copyPlacementSnapshot `json:",omitempty"`
}

func copyJSON(body []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(body))
	d.DisallowUnknownFields()
	if d.Decode(target) != nil || d.Decode(new(any)) != io.EOF {
		return domain.ErrInvalidProjectCopy
	}
	return nil
}

func copyFingerprint(input application.ProjectCopyInput) (string, error) {
	body, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(append([]byte("project-copy/v1\x00"), body...))
	return hex.EncodeToString(hash[:]), nil
}

func copyMediaBinding(job domain.ProjectCopyJob) mediaapp.ProjectCopyBinding {
	return mediaapp.ProjectCopyBinding{JobID: job.ID, OrgID: job.OrgID, SourceProjectID: job.SourceProjectID, TargetProjectID: job.TargetProjectID}
}

func copyCanvasBinding(job domain.ProjectCopyJob) canvasapp.ProjectCopyBinding {
	return canvasapp.ProjectCopyBinding{JobID: job.ID, OrgID: job.OrgID, SourceProjectID: job.SourceProjectID, TargetProjectID: job.TargetProjectID}
}

func copyMediaSnapshot(job domain.ProjectCopyJob) mediaapp.ProjectCopySnapshot {
	return mediaapp.ProjectCopySnapshot{ID: job.Manifest.MediaSnapshotID, ManifestSHA256: job.Manifest.MediaSHA256, Assets: job.Manifest.Assets, Renditions: job.Manifest.Renditions}
}

func copyCanvasSnapshot(job domain.ProjectCopyJob) canvasapp.ProjectCopySnapshot {
	return canvasapp.ProjectCopySnapshot{ID: job.Manifest.CanvasSnapshotID, ManifestSHA256: job.Manifest.CanvasSHA256, Documents: job.Manifest.Documents}
}

func (s *ProjectCopyStore) transactionOwners(tx *gorm.DB) (application.ProjectCopyOwners, error) {
	if s.owners == nil {
		return application.ProjectCopyOwners{}, workspacesource.ErrProjectDependencyUnavailable
	}
	owners := s.owners(tx)
	if owners.Media == nil || owners.Canvas == nil || owners.Budget == nil {
		return application.ProjectCopyOwners{}, workspacesource.ErrProjectDependencyUnavailable
	}
	return owners, nil
}

func copyPresets(tx *gorm.DB, source domain.Project, job uuid.UUID, target uuid.UUID, assets map[uuid.UUID]uuid.UUID) ([]domain.StylePreset, uuid.UUID, error) {
	var rows []struct {
		ID, OrgID                                       uuid.UUID
		ProjectID                                       *uuid.UUID
		Name, StyleType, PromptFragment, NegativePrompt string
		StyleSubtype                                    *string
		ReferenceAssets                                 platformdb.JSONB
	}
	scopeSub := tx.Table("workspace.project").Select("owner_scope_id").Where("id = ?", source.ID)
	if err := tx.Table("workspace.style_preset").
		Select("id, org_id, project_id, name, style_type, style_subtype, prompt_fragment, negative_prompt, array_to_json(reference_asset_ids) AS reference_assets").
		Where("org_id = ? AND owner_scope_id = (?) AND NOT is_delete AND (project_id = ? OR id = ?)",
			source.OrgID, scopeSub, source.ID, source.StylePresetID).
		Order("id").
		Scan(&rows).Error; err != nil {
		return nil, uuid.Nil, fmt.Errorf("freeze copy style presets: %w", err)
	}
	presets := make([]domain.StylePreset, 0, len(rows))
	selected := uuid.Nil
	for _, row := range rows {
		if row.ProjectID != nil && *row.ProjectID != source.ID {
			return nil, uuid.Nil, workspacesource.ErrStylePresetNotFound
		}
		preset := domain.StylePreset{ID: uuid.NewSHA1(job, []byte("preset/"+row.ID.String())), OrgID: source.OrgID, ProjectID: target, Name: row.Name, StyleType: row.StyleType, PromptFragment: row.PromptFragment, NegativePrompt: row.NegativePrompt}
		if row.StyleSubtype != nil {
			preset.StyleSubtype = *row.StyleSubtype
		}
		if json.Unmarshal(row.ReferenceAssets, &preset.ReferenceAssetIDs) != nil || preset.ReferenceAssetIDs == nil {
			return nil, uuid.Nil, domain.ErrInvalidProjectCopy
		}
		for i, id := range preset.ReferenceAssetIDs {
			mapped, found := assets[id]
			if !found || mapped == uuid.Nil || mapped == id {
				return nil, uuid.Nil, mediaapp.ErrProjectCopyMediaUnavailable
			}
			preset.ReferenceAssetIDs[i] = mapped
		}
		if row.ID == source.StylePresetID {
			if preset.StyleType != source.StyleType || preset.StyleSubtype != source.StyleSubtype {
				return nil, uuid.Nil, workspacesource.ErrStylePresetMismatch
			}
			selected = preset.ID
		}
		presets = append(presets, preset)
	}
	if source.StylePresetID != uuid.Nil && selected == uuid.Nil {
		return nil, uuid.Nil, workspacesource.ErrStylePresetNotFound
	}
	return presets, selected, nil
}

func createCopyTarget(tx *gorm.DB, source domain.Project, owner uuid.UUID, scope uuid.UUID, target uuid.UUID, name string, now time.Time) (domain.Project, error) {
	p := source
	p.ID, p.Name, p.StylePresetID = target, name, uuid.Nil
	p.CoverAssetID = nil
	p.CanvasID = uuid.Nil
	p.OwnerID = owner
	p.Status, p.ArchivedAt, p.Revision = "copying", nil, 1
	p.CreateTime, p.UpdateTime = now, now
	if p.Validate() != nil || p.IsDelete {
		return domain.Project{}, domain.ErrInvalidProjectCopy
	}
	var subtype *string
	if p.StyleSubtype != "" {
		s := p.StyleSubtype
		subtype = &s
	}
	ownerID := p.OwnerID
	rec := projectRecord{
		ID:                  p.ID,
		OrgID:               p.OrgID,
		OwnerScopeID:        scope,
		OwnerID:             &ownerID,
		StyleKey:            p.StyleKey,
		Name:                p.Name,
		Description:         p.Description,
		AspectRatio:         p.AspectRatio,
		StyleType:           p.StyleType,
		StyleSubtype:        subtype,
		Resolution:          p.Resolution,
		AllowOverseasModels: p.AllowOverseasModels,
		Status:              "copying",
		Revision:            1,
		CreateTime:          now,
		UpdateTime:          now,
	}
	if err := tx.Select(
		"id", "org_id", "owner_scope_id", "owner_id", "style_key", "name", "description",
		"aspect_ratio", "style_type", "style_subtype", "resolution", "allow_overseas_models",
		"status", "revision", "create_time", "update_time",
	).Create(&rec).Error; err != nil {
		return domain.Project{}, fmt.Errorf("create unpublished project target: %w", err)
	}
	return p, nil
}

func persistCopySettings(tx *gorm.DB, snapshot copyWorkspaceSnapshot) error {
	var ownerScope uuid.UUID
	if len(snapshot.Presets) > 0 {
		if err := tx.Table("workspace.project").Select("owner_scope_id").Where("id = ?", snapshot.Target.ID).Scan(&ownerScope).Error; err != nil {
			return fmt.Errorf("copy private style preset: %w", err)
		}
	}
	for _, preset := range snapshot.Presets {
		var subtype *string
		if preset.StyleSubtype != "" {
			s := preset.StyleSubtype
			subtype = &s
		}
		projectID := preset.ProjectID
		rec := stylePresetRecord{
			ID:                preset.ID,
			OrgID:             preset.OrgID,
			OwnerScopeID:      ownerScope,
			ProjectID:         &projectID,
			Name:              preset.Name,
			StyleType:         preset.StyleType,
			StyleSubtype:      subtype,
			PromptFragment:    preset.PromptFragment,
			NegativePrompt:    preset.NegativePrompt,
			ReferenceAssetIDs: pgUUIDArray(preset.ReferenceAssetIDs),
		}
		if err := tx.Select(
			"id", "org_id", "owner_scope_id", "project_id", "name", "style_type",
			"style_subtype", "prompt_fragment", "negative_prompt", "reference_asset_ids",
		).Create(&rec).Error; err != nil {
			return fmt.Errorf("copy private style preset: %w", err)
		}
	}
	defaults, err := json.Marshal(snapshot.DefaultModels)
	if err != nil {
		return err
	}
	var preset *uuid.UUID
	if snapshot.Target.StylePresetID != uuid.Nil {
		id := snapshot.Target.StylePresetID
		preset = &id
	}
	write := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", snapshot.Target.ID, snapshot.Target.OrgID, "copying").
		Updates(map[string]any{
			"style_preset_id": preset,
			"default_models":  platformdb.JSONB(defaults),
			"aigc_mark_style": platformdb.JSONB(snapshot.AIGCMarkStyle),
		})
	if write.Error != nil {
		return fmt.Errorf("copy project settings: %w", write.Error)
	}
	if write.RowsAffected != 1 {
		return domain.ErrProjectCopyStateConflict
	}
	return nil
}

// Create atomically freezes every owner and records one invisible target with a zero budget.
func (s *ProjectCopyStore) Create(ctx context.Context, actor identityapp.Principal, input application.ProjectCopyInput, now time.Time) (domain.ProjectCopyJob, error) {
	if s == nil || s.db == nil || s.work == nil || input.Validate() != nil || now.IsZero() {
		return domain.ProjectCopyJob{}, workspacesource.ErrProjectDependencyUnavailable
	}
	fingerprint, err := copyFingerprint(input)
	if err != nil {
		return domain.ProjectCopyJob{}, err
	}
	now = now.UTC().Truncate(time.Microsecond)
	var saved domain.ProjectCopyJob
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireRequest(ctx, tx, actor, true); err != nil {
			return err
		}
		if err := LockProjectLibrary(ctx, tx, actor); err != nil {
			return err
		}
		if err := advisoryLockKeyed(tx, 69360, actor.ScopeID.String()+":"+actor.ID.String()+":"+input.IdempotencyKey.String()); err != nil {
			return err
		}
		var accepted struct {
			OwnerScopeID      uuid.UUID
			ID                uuid.UUID
			RequestSHA256     string
			AdmissionResponse platformdb.JSONB
		}
		replayed := tx.Table("workspace.project_copy_job").
			Select("id, owner_scope_id, request_sha256, admission_response").
			Where("actor_id = ? AND org_id = ? AND idem_key = ?", actor.ID, actor.OrgID, input.IdempotencyKey).
			Scan(&accepted)
		if replayed.Error != nil {
			return replayed.Error
		}
		if replayed.RowsAffected == 1 {
			if accepted.OwnerScopeID != actor.ScopeID {
				return workspacesource.ErrIdempotencyConflict
			}
			if _, err := s.authorizedCopy(ctx, tx, actor, accepted.ID, true, false); err != nil {
				return err
			}
			if accepted.RequestSHA256 != fingerprint || copyJSON(accepted.AdmissionResponse, &saved) != nil || saved.Validate() != nil {
				return workspacesource.ErrIdempotencyConflict
			}
			return nil
		}
		var existing int64
		if err := tx.Table("infra.idempotency_record").
			Where("actor_id = ? AND idem_key = ? AND NOT is_delete AND expires_at > statement_timestamp()", actor.ID, input.IdempotencyKey.String()).
			Limit(1).Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return workspacesource.ErrIdempotencyConflict
		}
		if err := (&Store{scopes: s.requests}).authorizeProject(ctx, tx, actor, input.SourceProjectID, true); err != nil {
			return err
		}
		placement, err := FreezeCopyPlacement(ctx, tx, actor, input.SourceProjectID, input.Placement)
		if err != nil {
			return err
		}
		source, err := readLifecycleProject(tx, actor.OrgID, input.SourceProjectID, true)
		if err != nil {
			return err
		}
		if source.Project.IsDelete || (source.Project.Status != "active" && source.Project.Status != "archived") {
			return domain.ErrProjectStateConflict
		}
		if source.Project.Revision != input.ExpectedRevision {
			return domain.ErrProjectRevisionConflict
		}
		guard := s.work(tx)
		if guard == nil {
			return workspacesource.ErrProjectDependencyUnavailable
		}
		blocking, err := guard.HasInflightWork(ctx, actor, input.SourceProjectID)
		if err != nil {
			return err
		}
		if blocking {
			return domain.ErrProjectHasInflightOperations
		}
		owners, err := s.transactionOwners(tx)
		if err != nil {
			return err
		}
		saved = domain.ProjectCopyJob{RequestID: input.RequestID, ID: uuid.New(), OrgID: actor.OrgID, ActorID: actor.ID, SourceProjectID: input.SourceProjectID, SourceRevision: input.ExpectedRevision, TargetProjectID: uuid.New(), TargetName: input.TargetName, Status: "queued", Stage: "media", Revision: 1}
		target, err := createCopyTarget(tx, source.Project, actor.ID, actor.ScopeID, saved.TargetProjectID, input.TargetName, now)
		if err != nil {
			return err
		}
		targetPlacement, err := AttachCopyPlacement(ctx, tx, actor, target.ID, placement, now)
		if err != nil {
			return err
		}
		var script application.ProjectCopyScriptOwner
		var references []uuid.UUID
		if s.withScript {
			script, err = s.scriptOwner(tx, saved, uuid.Nil, "freeze")
			if err != nil {
				return err
			}
			references, err = script.ReferencedMedia(ctx, actor, copyBinding(saved))
			if err != nil {
				return err
			}
		}
		var bibleFacts []mediaapp.ReferenceFact
		if s.withBible {
			bible, err := s.bibleOwner(tx, saved, uuid.Nil, "freeze")
			if err != nil {
				return err
			}
			bibleFacts, err = bible.ReferencedMediaFacts(ctx, actor, copyBinding(saved))
			if err != nil {
				return err
			}
		}
		media, err := freezeProjectCopyMediaFacts(ctx, actor, owners.Media, copyMediaBinding(saved), now, references, bibleFacts)
		if err != nil {
			return err
		}
		if source.Project.CoverAssetID != nil {
			if owners.Cover == nil {
				return workspacesource.ErrProjectDependencyUnavailable
			}
			if err := owners.Cover.Freeze(ctx, actor, source.Project.ID, source.Project.CoverAssetID); err != nil {
				return err
			}
		}
		target.CoverAssetID, err = application.MapProjectCover(source.Project.CoverAssetID, media.AssetMapping)
		if err != nil {
			return err
		}
		canvas, err := owners.Canvas.Freeze(ctx, actor, copyCanvasBinding(saved), media.AssetMapping)
		if err != nil {
			return err
		}
		if source.Project.CanvasID != uuid.Nil {
			target.CanvasID = canvas.DocumentMapping[source.Project.CanvasID]
			if target.CanvasID == uuid.Nil || target.CanvasID == source.Project.CanvasID {
				return domain.ErrInvalidProjectCopy
			}
		}
		var mark struct{ AIGCMarkStyle platformdb.JSONB }
		if err := tx.Table("workspace.project").Select("aigc_mark_style").Where("id = ? AND org_id = ?", source.Project.ID, actor.OrgID).Scan(&mark).Error; err != nil {
			return err
		}
		presets, selected, err := copyPresets(tx, source.Project, saved.ID, target.ID, media.AssetMapping)
		if err != nil {
			return err
		}
		target.StylePresetID = selected
		workspace := copyWorkspaceSnapshot{SourceProjectID: source.Project.ID, SourceRevision: source.Project.Revision, Target: target, DefaultModels: source.DefaultModels, AIGCMarkStyle: json.RawMessage(mark.AIGCMarkStyle), Presets: presets, Placement: &copyPlacementSnapshot{Source: placement.Placement, SourceFolderRevision: placement.FolderRevision, Target: targetPlacement}}
		digest, body, err := copyWorkspaceDigest(workspace)
		if err != nil {
			return err
		}
		saved.Manifest = domain.ProjectCopyManifest{WorkspaceSHA256: digest, MediaSnapshotID: media.ID, MediaSHA256: media.ManifestSHA256, Assets: media.Assets, Renditions: media.Renditions, CanvasSnapshotID: canvas.ID, CanvasSHA256: canvas.ManifestSHA256, Documents: canvas.Documents}
		if s.withBible {
			bible, err := s.bibleOwner(tx, saved, uuid.Nil, "freeze")
			if err != nil {
				return err
			}
			snapshot, err := bible.Freeze(ctx, actor, copyBinding(saved), media.AssetMapping, now)
			if err != nil {
				return err
			}
			saved.Manifest.Bible = &snapshot
		}
		if s.withScript {
			script, err = s.scriptOwner(tx, saved, uuid.Nil, "freeze")
			if err != nil {
				return err
			}
			snapshot, err := script.Freeze(ctx, actor, copyBinding(saved), media.AssetMapping, now)
			if err != nil {
				return err
			}
			saved.Manifest.Script = &snapshot
		}
		if saved.Validate() != nil {
			return domain.ErrInvalidProjectCopy
		}
		if err := persistCopySettings(tx, workspace); err != nil {
			return err
		}
		if err := owners.Budget.CreateCopyTargetBudget(ctx, actor, target.ID); err != nil {
			return err
		}
		manifest, err := json.Marshal(saved.Manifest)
		if err != nil {
			return err
		}
		response, err := json.Marshal(saved)
		if err != nil {
			return err
		}
		if err := tx.Create(&projectCopyJobRecord{
			ID:                saved.ID,
			OrgID:             saved.OrgID,
			OwnerScopeID:      actor.ScopeID,
			ActorID:           saved.ActorID,
			SourceProjectID:   saved.SourceProjectID,
			SourceRevision:    saved.SourceRevision,
			TargetProjectID:   saved.TargetProjectID,
			TargetName:        saved.TargetName,
			Status:            "queued",
			Stage:             "media",
			Manifest:          platformdb.JSONB(manifest),
			WorkspaceSnapshot: platformdb.JSONB(body),
			IdemKey:           input.IdempotencyKey,
			RequestSHA256:     fingerprint,
			AdmissionResponse: platformdb.JSONB(response),
			RequestID:         input.RequestID,
		}).Error; err != nil {
			return fmt.Errorf("admit complete frozen copy: %w", err)
		}
		if err := tx.Select("id", "actor_id", "idem_key", "request_hash", "status_code", "response_body", "expires_at").
			Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "service_owner"}, {Name: "actor_id"}, {Name: "idem_key"}},
				DoUpdates: clause.Assignments(map[string]any{
					"request_hash":  gorm.Expr("excluded.request_hash"),
					"status_code":   202,
					"response_body": gorm.Expr("excluded.response_body"),
					"expires_at":    gorm.Expr("excluded.expires_at"),
					"is_delete":     false,
					"update_time":   gorm.Expr("statement_timestamp()"),
				}),
			}).Create(&idempotencyRecord{
			ID:           uuid.New(),
			ActorID:      actor.ID,
			IdemKey:      input.IdempotencyKey.String(),
			RequestHash:  fingerprint,
			StatusCode:   202,
			ResponseBody: platformdb.JSONB(response),
			ExpiresAt:    now.Add(24 * time.Hour),
		}).Error; err != nil {
			return err
		}
		if err := copyChanged(tx, saved, "requested", now); err != nil {
			return err
		}
		return copyAudit(tx, saved, actor, "project.copy_requested", input.RequestID, now)
	})
	return saved, err
}
