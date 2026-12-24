package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ProjectRetentionContent removes only module-owned, expired project content.
// Implementations use the transaction that holds the project/deletion batch lock.
type ProjectRetentionContent interface {
	ClearProjectContent(context.Context, uuid.UUID) error
}

// ProjectRetentionStore owns bounded, durable cleanup of expired deletion batches.
// It is an internal worker store, never a user-facing delete endpoint.
type ProjectRetentionStore struct {
	db      *gorm.DB
	content func(*gorm.DB) ProjectRetentionContent
}

// NewProjectRetentionStore injects transaction-bound content owners.
func NewProjectRetentionStore(db *gorm.DB, content func(*gorm.DB) ProjectRetentionContent) *ProjectRetentionStore {
	return &ProjectRetentionStore{db: db, content: content}
}

// EnqueueExpired records one immutable job for each expired project revision.
func (s *ProjectRetentionStore) EnqueueExpired(ctx context.Context, limit int) (int64, error) {
	if s == nil || s.db == nil || limit < 1 || limit > 500 {
		return 0, ErrUnavailable
	}
	var count int64
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var jobs []projectRetentionJobRecord
		if err := tx.Table("workspace.project p").
			Select("p.id AS project_id, p.org_id, p.owner_scope_id, p.revision AS deleted_revision, p.purge_after").
			Where("p.is_delete AND p.status IN ? AND p.owner_scope_id IS NOT NULL", []string{"active", "archived"}).
			Where("p.delete_time IS NOT NULL AND p.purge_after > p.delete_time AND p.purge_after <= clock_timestamp()").
			Where("NOT EXISTS (SELECT 1 FROM workspace.project_retention_job j WHERE j.project_id = p.id AND j.deleted_revision = p.revision)").
			Order("p.purge_after, p.id").
			Limit(limit).
			Scan(&jobs).Error; err != nil {
			return fmt.Errorf("enqueue expired projects: %w", err)
		}
		if len(jobs) == 0 {
			return nil
		}
		result := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "project_id"}, {Name: "deleted_revision"}},
			DoNothing: true,
		}).Create(&jobs)
		if result.Error != nil {
			return fmt.Errorf("enqueue expired projects: %w", result.Error)
		}
		count = result.RowsAffected
		return nil
	})
	return count, err
}

// ProcessNext locks a job and its exact project deletion version until cleanup commits.
// A rollback keeps the job pending; retries cannot touch a restored/newer version.
func (s *ProjectRetentionStore) ProcessNext(ctx context.Context) (bool, error) {
	if s == nil || s.db == nil || s.content == nil {
		return false, ErrUnavailable
	}
	var job struct {
		ProjectID, OrgID, OwnerScopeID uuid.UUID
		DeletedRevision                int64
		PurgeAfter                     time.Time
	}
	found := false
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		r := tx.Table("workspace.project_retention_job").
			Select("project_id, org_id, owner_scope_id, deleted_revision, purge_after").
			Where("status = ?", "pending").
			Order("purge_after, project_id").
			Limit(1).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Scan(&job)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 0 {
			return nil
		}
		found = true
		var p struct {
			OrgID, OwnerScopeID uuid.UUID
			Revision            int64
			IsDelete            bool
			PurgeAfter          *time.Time
			DeleteTime          *time.Time
		}
		r = tx.Table("workspace.project").
			Select("org_id, owner_scope_id, revision, is_delete, purge_after, delete_time").
			Where("id = ?", job.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&p)
		if r.Error != nil {
			return r.Error
		}
		now, err := readClockTimestamp(tx)
		if err != nil {
			return err
		}
		status := "skipped"
		if r.RowsAffected == 1 && p.IsDelete && p.Revision == job.DeletedRevision && p.OrgID == job.OrgID && p.OwnerScopeID == job.OwnerScopeID && p.DeleteTime != nil && p.PurgeAfter != nil && p.PurgeAfter.Equal(job.PurgeAfter) && p.PurgeAfter.After(*p.DeleteTime) && !now.Before(*p.PurgeAfter) {
			owner := s.content(tx)
			if owner == nil {
				return ErrUnavailable
			}
			if err := owner.ClearProjectContent(ctx, job.ProjectID); err != nil {
				return fmt.Errorf("clear expired project content: %w", err)
			}
			status = "completed"
		}
		return tx.Table("workspace.project_retention_job").
			Where("project_id = ? AND deleted_revision = ?", job.ProjectID, job.DeletedRevision).
			Updates(map[string]any{
				"status":       status,
				"completed_at": now,
				"attempts":     gorm.Expr("attempts + 1"),
				"last_error":   nil,
			}).Error
	})
	if err != nil && found {
		// Record only an error category; SQL errors may include private payloads.
		recordErr := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
			return tx.Table("workspace.project_retention_job").
				Where("project_id = ? AND deleted_revision = ? AND status = ?", job.ProjectID, job.DeletedRevision, "pending").
				Updates(map[string]any{
					"attempts":   gorm.Expr("attempts + 1"),
					"last_error": "content_cleanup_failed",
				}).Error
		})
		if recordErr != nil {
			return false, fmt.Errorf("record project retention failure: %w (cleanup: %w)", recordErr, err)
		}
	}
	return found, err
}
