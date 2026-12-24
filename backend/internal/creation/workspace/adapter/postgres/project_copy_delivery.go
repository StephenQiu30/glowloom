package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// VerifyDelivery requires the exact immutable command outbox and its current org-bound job.
func (s *ProjectCopyStore) VerifyDelivery(ctx context.Context, d application.ProjectCopyDelivery) (bool, error) {
	if s == nil || s.db == nil || d.EventID == uuid.Nil || d.OrgID == uuid.Nil || d.JobID == uuid.Nil {
		return false, domain.ErrInvalidProjectCopy
	}
	var valid bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Table("infra.outbox o").
			Joins("JOIN workspace.project_copy_job j ON j.id = ? AND j.org_id = ?", d.JobID, d.OrgID).
			Where("o.id = ? AND o.topic = ? AND o.partition_key = ?", d.EventID, "glowloom.workspace.project_copy_requested", d.JobID.String()).
			Where("o.payload->>'org_id' = ? AND o.payload->'data'->>'copy_job_id' = ?", d.OrgID.String(), d.JobID.String()).
			Where("o.payload->'data'->>'source_project_id' = ? AND o.payload->'data'->>'target_project_id' = ?", d.SourceProjectID.String(), d.TargetProjectID.String()).
			Where("(o.payload->'data'->>'revision')::bigint = ? AND o.payload->'data'->>'action' = ? AND o.payload->'data'->>'status' = ? AND o.payload->'data'->>'stage' = ?", d.Revision, d.Action, d.Status, d.Stage).
			Where("o.payload->'actor'->>'id' = ? AND o.payload->'actor'->>'kind' = ? AND o.payload->>'occurred_at' = ?", d.ActorID.String(), "user", d.OccurredAt.UTC().Format(time.RFC3339Nano)).
			Where("j.source_project_id = ? AND j.target_project_id = ?", d.SourceProjectID, d.TargetProjectID).
			Limit(1).Count(&count).Error; err != nil {
			return err
		}
		valid = count > 0
		if !valid {
			return domain.ErrInvalidProjectCopy
		}
		job, err := s.authorizedCopy(ctx, tx, identityapp.Principal{ID: d.ActorID, OrgID: d.OrgID}, d.JobID, true, true)
		if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) || errors.Is(err, identityapp.ErrForbidden) {
			valid = false
			return nil
		}
		if err != nil {
			return err
		}
		valid = job.Status != "succeeded" && job.Status != "cancelled"
		return nil
	})
	return valid, err
}

// Interrupt records timeout uncertainty while retaining the unacknowledged original worker.
func (s *ProjectCopyStore) Interrupt(ctx context.Context, id application.ProjectCopyWorkID) error {
	if s == nil || s.db == nil || id.OrgID == uuid.Nil || id.JobID == uuid.Nil || id.WorkerID == uuid.Nil {
		return domain.ErrInvalidProjectCopy
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		before, err := readCopyJob(tx, identityapp.Principal{OrgID: id.OrgID}, id.JobID, true)
		if err != nil {
			return err
		}
		if before.WorkerID != id.WorkerID || before.WorkerID == uuid.Nil || before.ExecutionUnconfirmed || before.Status == "succeeded" || before.Status == "cancelled" {
			return nil
		}
		after := before
		if err := after.Interrupt(id.WorkerID); err != nil {
			return err
		}
		if err := saveCopyJob(tx, before, after); err != nil {
			return err
		}
		return copyChanged(tx, after, "failed", time.Now())
	})
}
