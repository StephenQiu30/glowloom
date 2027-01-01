package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectWorkFactory binds owning modules' work evidence to this store's transaction.
type ProjectWorkFactory func(*gorm.DB) application.ProjectWorkGuard

// NewStoreWithProjectWorkGuard enables archival and deletion with explicit work evidence.
func NewStoreWithProjectWorkGuard(db *gorm.DB, work ProjectWorkFactory) *Store {
	return &Store{db: db, work: work}
}

type lifecycleProjectRow struct {
	OwnerID                                                       *uuid.UUID
	CanvasID                                                      *uuid.UUID
	StyleKey                                                      *string
	CoverAssetID                                                  *uuid.UUID
	ID, OrgID                                                     uuid.UUID
	Name, Description, AspectRatio, StyleType, Resolution, Status string
	StyleSubtype                                                  *string
	StylePresetID                                                 *uuid.UUID
	AllowOverseasModels, IsDelete                                 bool
	ArchivedAt, DeleteTime, PurgeAfter                            *time.Time
	Revision                                                      int64
	CreateTime, UpdateTime                                        time.Time
	DefaultModels                                                 string
}

func (r lifecycleProjectRow) snapshot() (application.ProjectSnapshot, error) {
	p := domain.Project{CoverAssetID: r.CoverAssetID, ID: r.ID, OrgID: r.OrgID, Name: r.Name, Description: r.Description, AspectRatio: r.AspectRatio, StyleType: r.StyleType, Resolution: r.Resolution, Status: r.Status, AllowOverseasModels: r.AllowOverseasModels, IsDelete: r.IsDelete, ArchivedAt: r.ArchivedAt, DeleteTime: r.DeleteTime, PurgeAfter: r.PurgeAfter, Revision: r.Revision, CreateTime: r.CreateTime, UpdateTime: r.UpdateTime}
	if r.StyleSubtype != nil {
		p.StyleSubtype = *r.StyleSubtype
	}
	if r.StylePresetID != nil {
		p.StylePresetID = *r.StylePresetID
	}
	if r.OwnerID != nil {
		p.OwnerID = *r.OwnerID
	}
	if r.CanvasID != nil {
		p.CanvasID = *r.CanvasID
	}
	p.StyleKey = r.StyleKey
	result := application.ProjectSnapshot{Project: p}
	if err := json.Unmarshal([]byte(r.DefaultModels), &result.DefaultModels); err != nil || result.DefaultModels == nil {
		return application.ProjectSnapshot{}, workspacesource.ErrProjectDependencyUnavailable
	}
	if err := result.Validate(); err != nil {
		return application.ProjectSnapshot{}, err
	}
	return result, nil
}

func readLifecycleProject(tx *gorm.DB, org, id uuid.UUID, write bool) (application.ProjectSnapshot, error) {
	q := tx.Table("workspace.project").
		Select("id, org_id, owner_id, initial_canvas_id AS canvas_id, style_key, name, description, aspect_ratio, style_type, style_subtype, style_preset_id, cover_asset_id, resolution, allow_overseas_models, status, is_delete, archived_at, delete_time, purge_after, revision, create_time, update_time, default_models::text AS default_models").
		Where("id = ? AND org_id = ?", id, org)
	if write {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	} else {
		q = q.Where("NOT is_delete AND status IN ?", []string{"active", "archived"}).
			Clauses(clause.Locking{Strength: "SHARE"})
	}
	var row lifecycleProjectRow
	read := q.Scan(&row)
	if read.Error != nil {
		return application.ProjectSnapshot{}, fmt.Errorf("read project lifecycle row: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return application.ProjectSnapshot{}, ErrProjectNotFound
	}
	return row.snapshot()
}

// ReadProjectSnapshot returns complete safe settings while holding the project read lock.
func (s *Store) ReadProjectSnapshot(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (application.ProjectSnapshot, error) {
	if s == nil || s.db == nil {
		return application.ProjectSnapshot{}, ErrUnavailable
	}
	var saved application.ProjectSnapshot
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorizeProject(ctx, tx, actor, id, false); err != nil {
			return err
		}
		var err error
		saved, err = readLifecycleProject(tx, actor.OrgID, id, false)
		if err != nil {
			return err
		}
		saved.CoverUnavailable, err = s.projectCoverUnavailable(ctx, tx, actor, saved.Project)
		if err != nil {
			return err
		}
		var activity struct {
			ModifiedAt time.Time
			Basis      string
		}
		if err := tx.Table("workspace.project p").
			Select("COALESCE(a.modified_at, p.create_time) AS modified_at, COALESCE(a.basis, 'created') AS basis").
			Joins("LEFT JOIN workspace.project_activity a ON a.project_id = p.id").
			Where("p.id = ?", id).
			Scan(&activity).Error; err != nil {
			return err
		}
		saved.LastModifiedAt = &activity.ModifiedAt
		saved.LastModifiedBasis = &activity.Basis
		return nil
	})
	if err != nil {
		return application.ProjectSnapshot{}, fmt.Errorf("read project snapshot transaction: %w", err)
	}
	return saved, nil
}

// ApplyProjectChange commits project CAS, safe events, and a stable receipt together.
// The project lock also serializes generation, canvas, and media-tool admission.
func (s *Store) ApplyProjectChange(ctx context.Context, actor identityapp.Principal, input application.ProjectChangeInput, now time.Time) (application.ProjectSnapshot, error) {
	if s == nil || s.db == nil {
		return application.ProjectSnapshot{}, ErrUnavailable
	}
	if err := input.Validate(); err != nil {
		return application.ProjectSnapshot{}, err
	}
	if now.IsZero() {
		return application.ProjectSnapshot{}, application.ErrInvalidProjectChange
	}
	fingerprint, err := projectChangeFingerprint(actor, input)
	if err != nil {
		return application.ProjectSnapshot{}, err
	}
	var saved application.ProjectSnapshot
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) (err error) {
		defer func() {
			if err == nil {
				saved.CoverUnavailable, err = s.projectCoverUnavailable(ctx, tx, actor, saved.Project)
			}
		}()
		if err := s.authorizeProject(ctx, tx, actor, input.Patch.ProjectID, true); err != nil {
			return err
		}
		if err := advisoryLockKeyed(tx, 69360, actor.ID.String()+":"+input.IdempotencyKey.String()); err != nil {
			return fmt.Errorf("lock project lifecycle request: %w", err)
		}
		current, err := readLifecycleProject(tx, actor.OrgID, input.Patch.ProjectID, true)
		if err != nil {
			return err
		}
		found, err := replayProjectChange(tx, actor, input, fingerprint, &saved)
		if err != nil || found {
			return err
		}
		if current.Project.Revision != input.Patch.ExpectedRevision {
			return domain.ErrProjectRevisionConflict
		}
		// Read database time after acquiring the project lock. A restore that
		// waited behind another transaction cannot reuse an earlier deadline check.
		lockedAt, err := readClockTimestamp(tx)
		if err != nil {
			return fmt.Errorf("read locked project time: %w", err)
		}
		if lockedAt.After(now) {
			now = lockedAt.UTC()
		}
		blocking := false
		if input.Action == "archive" || input.Action == "delete" || input.Action == "unarchive" || input.Action == "restore" {
			if current.Project.IsDelete && input.Action != "restore" {
				return domain.ErrProjectStateConflict
			}
			if input.Action == "archive" {
				if err := current.Project.CanWrite(); err != nil {
					return err
				}
			}
			if s.work == nil {
				return workspacesource.ErrProjectDependencyUnavailable
			}
			guard := s.work(tx)
			if guard == nil {
				return workspacesource.ErrProjectDependencyUnavailable
			}
			blocking, err = guard.HasInflightWork(ctx, actor, current.Project.ID)
			if err != nil {
				return fmt.Errorf("read project inflight work: %w", err)
			}
		}
		after, events, err := application.PrepareProjectChange(actor, input, current.Project, now, blocking)
		if err != nil {
			return err
		}
		if id := input.Patch.StylePresetID; id != nil && *id != uuid.Nil && *id != current.Project.StylePresetID {
			if err := ensureOfficialStyle(tx, actor.OrgID, actor.ScopeID, *id); err != nil {
				return err
			}
			// Library presets are visual overrides independent of the creation style type.
			if _, err := readLibraryStyle(tx, actor, *id, false, false); err != nil {
				if !errors.Is(err, ErrStylePresetNotFound) {
					return err
				}
				if err := requireUsablePreset(tx, after, actor.ScopeID); err != nil {
					return err
				}
			}
		}
		if input.Patch.SetCover {
			if err := s.requireProjectCover(ctx, tx, actor, after); err != nil {
				return err
			}
		}
		if len(events) == 0 {
			saved = current
			return recordProjectChange(tx, actor, input, fingerprint, saved)
		}
		var preset *uuid.UUID
		if after.StylePresetID != uuid.Nil {
			id := after.StylePresetID
			preset = &id
		}
		write := tx.Table("workspace.project").
			Where("id = ? AND org_id = ? AND revision = ?", after.ID, actor.OrgID, current.Project.Revision).
			Updates(map[string]any{
				"aspect_ratio":          after.AspectRatio,
				"name":                  after.Name,
				"description":           after.Description,
				"style_preset_id":       preset,
				"cover_asset_id":        after.CoverAssetID,
				"allow_overseas_models": after.AllowOverseasModels,
				"status":                after.Status,
				"is_delete":             after.IsDelete,
				"archived_at":           after.ArchivedAt,
				"delete_time":           after.DeleteTime,
				"purge_after":           after.PurgeAfter,
				"revision":              after.Revision,
			})
		if write.Error != nil {
			return fmt.Errorf("persist project lifecycle: %w", write.Error)
		}
		if write.RowsAffected != 1 {
			return domain.ErrProjectRevisionConflict
		}
		if input.Action == "patch" && projectMetadataChanged(current.Project, after) {
			if err := markProjectActivity(tx, after.ID, "metadata"); err != nil {
				return err
			}
		}
		for _, event := range events {
			result := insertOutboxEvent(tx, event.ID, event.Topic, event.PartitionKey, event.Payload)
			if result.Error != nil {
				return fmt.Errorf("persist project lifecycle event: %w", result.Error)
			}
			if result.RowsAffected != 1 {
				return workspacesource.ErrProjectDependencyUnavailable
			}
		}
		saved, err = readLifecycleProject(tx, actor.OrgID, after.ID, true)
		if err != nil {
			return err
		}
		return recordProjectChange(tx, actor, input, fingerprint, saved)
	})
	if err != nil {
		return application.ProjectSnapshot{}, fmt.Errorf("project lifecycle transaction: %w", err)
	}
	return saved, nil
}

func projectChangeFingerprint(actor identityapp.Principal, input application.ProjectChangeInput) (string, error) {
	p := input.Patch
	var cover *projectCoverPatch
	if p.SetCover {
		cover = &projectCoverPatch{AssetID: p.CoverAssetID}
	}
	body, err := json.Marshal(struct {
		Contract          string
		Org, Project      uuid.UUID
		Action            string
		Revision          int64
		Name, Description *string
		Preset            *uuid.UUID
		Overseas          *bool
		Ratio             *string            `json:"Ratio,omitempty"`
		Cover             *projectCoverPatch `json:"Cover,omitempty"`
	}{"project.lifecycle.v1", actor.OrgID, p.ProjectID, input.Action, p.ExpectedRevision, p.Name, p.Description, p.StylePresetID, p.AllowOverseasModels, p.AspectRatio, cover})
	if err != nil {
		return "", fmt.Errorf("encode project change fingerprint: %w", err)
	}
	digest := sha256.Sum256(body)
	return hex.EncodeToString(digest[:]), nil
}

var _ application.ProjectLifecycleStore = (*Store)(nil)

// ProjectImageStyle reads only the text authorized for this project's current creator.
func ProjectImageStyle(ctx context.Context, db *gorm.DB, actor identityapp.Principal, project uuid.UUID) (json.RawMessage, error) {
	var projectStyle struct{ StylePresetID *uuid.UUID }
	tx := db.WithContext(ctx)
	if err := tx.Table("workspace.project").Select("style_preset_id").Where("id = ? AND org_id = ? AND NOT is_delete", project, actor.OrgID).Take(&projectStyle).Error; err != nil {
		return nil, err
	}
	if projectStyle.StylePresetID == nil {
		return nil, nil
	}
	row, err := readLibraryStyle(tx, actor, *projectStyle.StylePresetID, false, false)
	if errors.Is(err, workspacesource.ErrStylePresetNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]string{"id": row.ID.String(), "name": row.Name, "prompt_fragment": row.PromptFragment, "negative_prompt": row.NegativePrompt})
}
