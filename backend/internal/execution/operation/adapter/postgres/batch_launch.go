package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// AcquireBatchLaunch reserves one durable project/provider slot before the
// parent starts a child. A false result means capacity or state is not ready.
// The operation ID is the idempotency key when an Activity response is lost.
func (s *Store) AcquireBatchLaunch(ctx context.Context, batchID, operationID uuid.UUID) (bool, error) {
	if s == nil || s.db == nil {
		return false, ErrUnavailable
	}
	if batchID == uuid.Nil || operationID == uuid.Nil {
		return false, application.ErrInvalidWorkflowBatch
	}
	var acquired bool
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := s.requireWorker(tx, operationID, true); err != nil {
			return err
		}
		var item struct {
			ProjectID             uuid.UUID
			BatchID               *uuid.UUID
			ModelProfileVersionID *uuid.UUID
			ReusedFromID          *uuid.UUID
		}
		read := tx.Table("operation.operation").
			Select("project_id, batch_id, model_profile_version_id, reused_from_id").
			Where("id = ? AND NOT is_delete", operationID).
			Scan(&item)
		if read.Error != nil {
			return fmt.Errorf("read batch launch member: %w", read.Error)
		}
		if read.RowsAffected != 1 || item.BatchID == nil || *item.BatchID != batchID {
			return application.ErrInvalidWorkflowBatch
		}
		var providerID *uuid.UUID
		providerLimit := 0
		if item.ReusedFromID == nil {
			if item.ModelProfileVersionID == nil {
				return application.ErrWorkflowModelUnavailable
			}
			var provider struct {
				ID               uuid.UUID
				ConcurrencyLimit int
			}
			read = tx.Table("catalog.model_profile_version AS v").
				Select("p.id, p.concurrency_limit").
				Joins("JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
				Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
				Where("v.id = ? AND NOT v.is_delete AND NOT m.is_delete AND NOT p.is_delete AND p.status = 'active'", *item.ModelProfileVersionID).
				Scan(&provider)
			if read.Error != nil {
				return fmt.Errorf("read batch provider capacity: %w", read.Error)
			}
			if read.RowsAffected != 1 || provider.ID == uuid.Nil || provider.ConcurrencyLimit < 1 {
				return application.ErrWorkflowModelUnavailable
			}
			providerID = &provider.ID
			if err := advisoryLockByHash(tx, provider.ID.String()); err != nil {
				return fmt.Errorf("lock batch provider admission: %w", err)
			}
			read = tx.Table("catalog.provider").
				Select("concurrency_limit").
				Where("id = ? AND NOT is_delete AND status = 'active'", provider.ID).
				Scan(&providerLimit)
			if read.Error != nil {
				return fmt.Errorf("recheck batch provider capacity: %w", read.Error)
			}
			if read.RowsAffected != 1 || providerLimit < 1 {
				return application.ErrWorkflowModelUnavailable
			}
		}
		var project struct{ ID uuid.UUID }
		read = tx.Table("workspace.project").
			Select("id").
			Where("id = ? AND NOT is_delete", item.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&project)
		if read.Error != nil {
			return fmt.Errorf("lock batch project capacity: %w", read.Error)
		}
		if read.RowsAffected != 1 {
			return application.ErrInvalidWorkflowBatch
		}
		var batch struct {
			Status            string
			PausedReason      *string
			CancelRequestedAt *time.Time
			Scope             string
		}
		read = tx.Table("operation.batch").
			Select("status, paused_reason, cancel_requested_at, scope::text AS scope").
			Where("id = ? AND project_id = ? AND NOT is_delete", batchID, item.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&batch)
		if read.Error != nil {
			return fmt.Errorf("lock batch launch state: %w", read.Error)
		}
		if read.RowsAffected != 1 || batch.Status != "running" || batch.PausedReason != nil ||
			batch.CancelRequestedAt != nil {
			return nil
		}
		var operation struct {
			Status        string
			ReservationID *uuid.UUID
			WorkflowID    *string
		}
		read = tx.Table("operation.operation").
			Select("status, reservation_id, workflow_id").
			Where("id = ? AND batch_id = ? AND NOT is_delete", operationID, batchID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&operation)
		if read.Error != nil {
			return fmt.Errorf("lock batch launch operation: %w", read.Error)
		}
		if read.RowsAffected != 1 || operation.Status != "confirmed" {
			return nil
		}
		if operation.ReservationID == nil || *operation.ReservationID == uuid.Nil ||
			operation.WorkflowID == nil || *operation.WorkflowID != "operation/"+operationID.String() {
			return application.ErrInvalidWorkflowBatch
		}
		var existing struct{ State string }
		read = tx.Table("operation.batch_launch").
			Select("state").
			Where("operation_id = ?", operationID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&existing)
		if read.Error != nil {
			return fmt.Errorf("read existing batch launch: %w", read.Error)
		}
		if read.RowsAffected == 1 {
			if existing.State != "active" {
				return application.ErrInvalidWorkflowBatch
			}
			acquired = true
			return nil
		}
		var frozenScope struct {
			CanvasID    *uuid.UUID `json:"canvas_id"`
			NodeID      *uuid.UUID `json:"node_id"`
			Concurrency int        `json:"concurrency"`
		}
		if err := json.Unmarshal([]byte(batch.Scope), &frozenScope); err != nil {
			return application.ErrInvalidWorkflowBatch
		}
		if frozenScope.NodeID != nil {
			if frozenScope.CanvasID == nil || *frozenScope.CanvasID == uuid.Nil || *frozenScope.NodeID == uuid.Nil || frozenScope.Concurrency < 1 || frozenScope.Concurrency > 32 {
				return application.ErrInvalidWorkflowBatch
			}
			// The project admission lock above serializes every split batch.
			// Count the saved source node across batches and revisions, retaining
			// the lowest frozen limit while an older batch still owns a slot.
			var source struct {
				Active int64
				Limit  *int
			}
			if err := tx.Table("operation.batch_launch AS l").
				Select(`count(*) AS active, min((b.scope->>'concurrency')::integer) AS "limit"`).
				Joins("JOIN operation.batch AS b ON b.id = l.batch_id").
				Where("l.project_id = ? AND l.state = 'active' AND b.scope->>'canvas_id' = ? AND b.scope->>'node_id' = ?", item.ProjectID, frozenScope.CanvasID.String(), frozenScope.NodeID.String()).
				Scan(&source).Error; err != nil {
				return fmt.Errorf("count saved canvas batch capacity: %w", err)
			}
			limit := frozenScope.Concurrency
			if source.Limit != nil {
				if *source.Limit < 1 || *source.Limit > 32 {
					return application.ErrInvalidWorkflowBatch
				}
				limit = min(limit, *source.Limit)
			}
			if source.Active >= int64(limit) {
				return nil
			}
		}
		var activeProject int64
		if err := tx.Table("operation.batch_launch").
			Where("project_id = ? AND state = 'active'", item.ProjectID).
			Count(&activeProject).Error; err != nil {
			return fmt.Errorf("count active project batch launches: %w", err)
		}
		if activeProject >= 20 {
			return nil
		}
		if providerID != nil {
			var activeProvider int64
			if err := tx.Table("operation.batch_launch").
				Where("provider_id = ? AND state = 'active'", *providerID).
				Count(&activeProvider).Error; err != nil {
				return fmt.Errorf("count active provider batch launches: %w", err)
			}
			if activeProvider >= int64(providerLimit) {
				return nil
			}
		}
		insert := tx.Table("operation.batch_launch").Create(map[string]any{
			"operation_id": operationID,
			"batch_id":     batchID,
			"project_id":   item.ProjectID,
			"provider_id":  providerID,
			"state":        "active",
		})
		if insert.Error != nil {
			return fmt.Errorf("reserve batch launch slot: %w", insert.Error)
		}
		if insert.RowsAffected != 1 {
			return application.ErrInvalidWorkflowBatch
		}
		acquired = true
		return nil
	})
	if err != nil {
		return false, fmt.Errorf("acquire batch launch: %w", err)
	}
	return acquired, nil
}

// ReleaseBatchLaunchInTransaction frees an active slot in the same transaction
// that records a child operation's terminal state and billing settlement.
func (s *Store) ReleaseBatchLaunchInTransaction(ctx context.Context, tx *gorm.DB, operationID uuid.UUID) error {
	if s == nil || s.db == nil || tx == nil || operationID == uuid.Nil {
		return application.ErrInvalidWorkflowBatch
	}
	result := tx.WithContext(ctx).Table("operation.batch_launch AS l").
		Where("l.operation_id = ? AND l.state = 'active'", operationID).
		Where("EXISTS (SELECT 1 FROM operation.operation AS o WHERE o.id = l.operation_id AND o.status IN ('completed', 'failed', 'cancelled') AND o.settled_micros IS NOT NULL)").
		Updates(map[string]any{
			"state":       "done",
			"released_at": gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("release batch launch slot: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		var activeCount int64
		if err := tx.WithContext(ctx).Table("operation.batch_launch").
			Where("operation_id = ? AND state = 'active'", operationID).
			Limit(1).
			Count(&activeCount).Error; err != nil {
			return fmt.Errorf("check unreleased batch launch slot: %w", err)
		}
		if activeCount > 0 {
			return application.ErrInvalidWorkflowBatch
		}
	}
	return nil
}
