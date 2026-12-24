package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// MarkQueuedWorkflowOperationCancelling claims a child before any provider
// call, even if it already holds a launch slot. The status transition races
// safely with the child's move to submitting and provider-call recording.
// A true result can be followed by the independent, replayable zero-cost
// settlement; the parent retries after a crash between these steps.
func (s *Store) MarkQueuedWorkflowOperationCancelling(ctx context.Context, batchID, operationID uuid.UUID) (bool, error) {
	if s == nil || s.db == nil {
		return false, ErrUnavailable
	}
	if batchID == uuid.Nil || operationID == uuid.Nil {
		return false, application.ErrInvalidWorkflowBatch
	}
	var claimed bool
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var batch struct {
			ProjectID         uuid.UUID
			Status            string
			CancelRequestedAt *time.Time
		}
		read := tx.Table("operation.batch").
			Select("project_id, status, cancel_requested_at").
			Where("id = ? AND NOT is_delete", batchID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&batch)
		if read.Error != nil {
			return fmt.Errorf("lock batch cancellation intent: %w", read.Error)
		}
		if read.RowsAffected != 1 || batch.CancelRequestedAt == nil ||
			(batch.Status != string(domain.BatchStatusRunning) && batch.Status != string(domain.BatchStatusCancelled)) {
			return application.ErrInvalidWorkflowBatch
		}
		var item struct {
			Status        string
			ReservationID *uuid.UUID
			WorkflowID    *string
		}
		read = tx.Table("operation.operation").
			Select("status, reservation_id, workflow_id").
			Where("id = ? AND batch_id = ? AND project_id = ? AND NOT is_delete", operationID, batchID, batch.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&item)
		if read.Error != nil {
			return fmt.Errorf("lock queued batch child: %w", read.Error)
		}
		if read.RowsAffected != 1 || item.ReservationID == nil || *item.ReservationID == uuid.Nil ||
			item.WorkflowID == nil || *item.WorkflowID != "operation/"+operationID.String() {
			return application.ErrInvalidWorkflowBatch
		}
		var callCount int64
		if err := tx.Table("operation.provider_call").
			Where("operation_id = ? AND NOT is_delete", operationID).
			Limit(1).
			Count(&callCount).Error; err != nil {
			return fmt.Errorf("check queued child provider calls: %w", err)
		}
		if callCount > 0 {
			return nil
		}
		switch domain.Status(item.Status) {
		case domain.StatusConfirmed, domain.StatusSubmitting:
			from := domain.Status(item.Status)
			_, err := s.withDB(tx).TransitionWorkflowOperation(ctx, application.TransitionInput{
				OperationID: operationID, From: []domain.Status{from},
				To: domain.StatusCancelling, Reason: "batch_cancel_queued",
			})
			if err != nil {
				return fmt.Errorf("mark queued child cancelling: %w", err)
			}
			claimed = true
		case domain.StatusCancelling, domain.StatusCancelled:
			claimed = true
		default:
			return application.ErrInvalidWorkflowBatch
		}
		return nil
	})
	if err != nil {
		return false, fmt.Errorf("claim queued batch cancellation: %w", err)
	}
	return claimed, nil
}
