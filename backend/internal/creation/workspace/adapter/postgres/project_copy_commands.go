package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Change persists one cancellation/retry command and its original result for replay.
func (s *ProjectCopyStore) Change(ctx context.Context, actor identityapp.Principal, id uuid.UUID, action string, expected int64, key uuid.UUID, requestID string) (domain.ProjectCopyJob, error) {
	if s == nil || s.db == nil || id == uuid.Nil || key == uuid.Nil || expected < 1 || (action != "retry" && action != "cancel" && action != "reconcile") {
		return domain.ProjectCopyJob{}, domain.ErrInvalidProjectCopy
	}
	body, err := json.Marshal(struct {
		ID               uuid.UUID
		Action           string
		ExpectedRevision int64
	}{id, action, expected})
	if err != nil {
		return domain.ProjectCopyJob{}, err
	}
	digest := sha256.Sum256(append([]byte("project-copy-command/v1\x00"), body...))
	fingerprint := hex.EncodeToString(digest[:])
	var saved domain.ProjectCopyJob
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := advisoryLockKeyed(tx, 69360, actor.ScopeID.String()+":"+actor.ID.String()+":"+key.String()); err != nil {
			return err
		}
		before, err := s.authorizedCopy(ctx, tx, actor, id, true, false)
		if err != nil {
			return err
		}
		if action != "cancel" && (action != "reconcile" || !before.CancellationRequested) && before.ExecutionActor() != actor.ID {
			return identityapp.ErrForbidden
		}
		var recorded struct {
			RequestSHA256 string
			ResponseBody  platformdb.JSONB
		}
		read := tx.Table("workspace.project_copy_command").
			Select("request_sha256, response_body").
			Where("actor_id = ? AND idem_key = ?", actor.ID, key).
			Scan(&recorded)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected == 1 {
			if recorded.RequestSHA256 != fingerprint || copyJSON(recorded.ResponseBody, &saved) != nil || saved.Validate() != nil || saved.OrgID != actor.OrgID || saved.ID != id {
				return workspacesource.ErrIdempotencyConflict
			}
			return nil
		}
		var existing int64
		if err := tx.Table("infra.idempotency_record").
			Where("actor_id = ? AND idem_key = ? AND NOT is_delete AND expires_at > statement_timestamp()", actor.ID, key.String()).
			Limit(1).Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return workspacesource.ErrIdempotencyConflict
		}
		if before.Revision != expected {
			return domain.ErrProjectRevisionConflict
		}
		saved = before
		switch action {
		case "cancel":
			err = saved.RequestCancelBy(actor.ID)
		case "retry":
			err = saved.Retry()
		case "reconcile":
			err = saved.RequestReconciliation()
		}
		if err != nil {
			return err
		}
		if saved.Revision != before.Revision {
			saved.ExecutionActorID = actor.ID
			if err := saveCopyJob(tx, before, saved); err != nil {
				return err
			}
			if err := copyChanged(tx, saved, action, time.Now()); err != nil {
				return err
			}
		}
		if err := copyAudit(tx, saved, actor, "project.copy_"+action, requestID, time.Now()); err != nil {
			return err
		}
		response, err := json.Marshal(saved)
		if err != nil {
			return err
		}
		if err := tx.Create(&projectCopyCommandRecord{
			ID:            uuid.New(),
			CopyJobID:     saved.ID,
			ActorID:       actor.ID,
			IdemKey:       key,
			RequestSHA256: fingerprint,
			ResponseBody:  platformdb.JSONB(response),
		}).Error; err != nil {
			return err
		}
		return tx.Select("id", "actor_id", "idem_key", "request_hash", "status_code", "response_body", "expires_at").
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
			IdemKey:      key.String(),
			RequestHash:  fingerprint,
			StatusCode:   202,
			ResponseBody: platformdb.JSONB(response),
			ExpiresAt:    time.Now().UTC().Add(24 * time.Hour),
		}).Error
	})
	return saved, err
}

// HasInflightWork protects both source pins and an unpublished target during lifecycle changes.
func (s *ProjectCopyStore) HasInflightWork(ctx context.Context, actor identityapp.Principal, projectID uuid.UUID) (bool, error) {
	if s == nil || s.db == nil || actor.OrgID == uuid.Nil || projectID == uuid.Nil {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	var count int64
	err := s.db.WithContext(ctx).Table("workspace.project_copy_job").
		Where("org_id = ? AND (source_project_id = ? OR target_project_id = ?) AND status NOT IN ?",
			actor.OrgID, projectID, projectID, []string{"succeeded", "cancelled"}).
		Limit(1).Count(&count).Error
	return count > 0, err
}

var _ application.ProjectCopyAdmissionStore = (*ProjectCopyStore)(nil)
var _ application.ProjectWorkGuard = (*ProjectCopyStore)(nil)
