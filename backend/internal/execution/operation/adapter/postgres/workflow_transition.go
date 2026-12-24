package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

var (
	// ErrInvalidTransitionInput means a workflow state write is incomplete.
	ErrInvalidTransitionInput = application.ErrInvalidTransitionInput
	// ErrTransitionConflict means the persisted state differs from the expected one.
	ErrTransitionConflict = application.ErrTransitionConflict
	// ErrTerminalTransitionRequiresSettlement keeps terminal status and billing atomic.
	ErrTerminalTransitionRequiresSettlement = errors.New("terminal operation transition requires settlement")
)

// TransitionWorkflowOperation conditionally writes status, private history, and
// a project-scoped realtime event in one transaction. An exact replay is read
// only; terminal transitions must use the settlement transaction instead.
func (s *Store) TransitionWorkflowOperation(ctx context.Context, input application.TransitionInput) (domain.Status, error) {
	if s == nil || s.db == nil {
		return "", ErrUnavailable
	}
	if err := validateTransitionInput(input); err != nil {
		return "", err
	}
	var status domain.Status
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if input.To != domain.StatusUnknown && input.To != domain.StatusManual && input.To != domain.StatusCancelling {
			if err := s.requireWorker(tx, input.OperationID, true); err != nil {
				return err
			}
		}
		var row workflowTransitionRow
		result := tx.Table("operation.operation").
			Select("id, project_id, batch_id, target_type, target_id, status, provider_request_key").
			Where("id = ? AND NOT is_delete", input.OperationID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("lock workflow operation: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		current := domain.Status(row.Status)
		if current == input.To {
			if !matchesTransitionReplay(row, input) {
				return ErrTransitionConflict
			}
			if input.ProviderTaskID != nil {
				var recorded struct{ ProviderTaskID *string }
				result = tx.Table("operation.operation_event").
					Select("detail ->> 'provider_task_id' AS provider_task_id").
					Where("operation_id = ? AND to_status = ? AND detail ? 'provider_task_id' AND NOT is_delete", input.OperationID, string(input.To)).
					Order("create_time DESC, id DESC").
					Limit(1).
					Scan(&recorded)
				if result.Error != nil {
					return fmt.Errorf("read replay provider task: %w", result.Error)
				}
				if result.RowsAffected != 1 || recorded.ProviderTaskID == nil || *recorded.ProviderTaskID != *input.ProviderTaskID {
					return ErrTransitionConflict
				}
			}
			status = current
			return nil
		}
		if !containsTransitionFrom(input.From, current) {
			return ErrTransitionConflict
		}
		if err := current.CanTransitionTo(input.To); err != nil {
			return err
		}
		if row.TargetType == nil || *row.TargetType == "" {
			return ErrInvalidTransitionInput
		}
		if input.To == domain.StatusSucceeded && current != domain.StatusSubmitted {
			var present int
			r := tx.Table("operation.provider_result").
				Select("1").
				Where("operation_id = ? AND result->>'state' = 'succeeded'", input.OperationID).
				Scan(&present)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return application.ErrProviderCallConflict
			}
		}
		if input.To == domain.StatusSubmitting {
			if err := s.checkWorkflowInputsForSubmission(tx, input.OperationID, row.ProjectID); err != nil {
				return err
			}
		}
		requestKey := row.ProviderRequestKey
		if input.ProviderRequestKey != nil {
			if requestKey != nil && *requestKey != *input.ProviderRequestKey {
				return ErrTransitionConflict
			}
			requestKey = input.ProviderRequestKey
		}
		updates := map[string]any{
			"status":               string(input.To),
			"provider_request_key": requestKey,
			"update_time":          gorm.Expr("now()"),
		}
		if input.To == domain.StatusSubmitting {
			updates["started_at"] = gorm.Expr("COALESCE(started_at, now())")
		}
		result = tx.Table("operation.operation").
			Where("id = ? AND status = ? AND NOT is_delete", input.OperationID, row.Status).
			Updates(updates)
		if result.Error != nil {
			return fmt.Errorf("transition workflow operation: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrTransitionConflict
		}
		detail := map[string]any{}
		if input.ProviderTaskID != nil {
			detail["provider_task_id"] = *input.ProviderTaskID
		}
		if err := appendWorkflowTransition(tx, row, current, input, detail); err != nil {
			return err
		}
		if input.To == domain.StatusUnknown {
			if err := s.billingStore(tx).QueueOperationCreditSettlementOutcomeInTransaction(
				ctx, tx, input.OperationID, "unknown", 0, time.Now().UTC(),
			); err != nil {
				return fmt.Errorf("queue unknown operation credit outcome: %w", err)
			}
		}
		status = input.To
		return nil
	})
	if err != nil {
		return "", fmt.Errorf("transition workflow operation transaction: %w", err)
	}
	return status, nil
}

type workflowTransitionRow struct {
	ID                 uuid.UUID
	ProjectID          uuid.UUID
	BatchID            *uuid.UUID
	TargetType         *string
	TargetID           *uuid.UUID
	Status             string
	ProviderRequestKey *string
}

func validateTransitionInput(input application.TransitionInput) error {
	if input.OperationID == uuid.Nil || len(input.From) == 0 || len(input.From) > 8 ||
		input.To.IsTerminal() || len(input.Reason) > 128 ||
		(input.ProviderRequestKey != nil && (strings.TrimSpace(*input.ProviderRequestKey) == "" || len(*input.ProviderRequestKey) > 256)) ||
		(input.ProviderTaskID != nil && (strings.TrimSpace(*input.ProviderTaskID) == "" || len(*input.ProviderTaskID) > 256)) {
		if input.To.IsTerminal() {
			return ErrTerminalTransitionRequiresSettlement
		}
		return ErrInvalidTransitionInput
	}
	if input.To == domain.StatusSubmitting && input.ProviderRequestKey == nil {
		return ErrInvalidTransitionInput
	}
	if input.To == domain.StatusSubmitted && input.ProviderTaskID == nil {
		return ErrInvalidTransitionInput
	}
	manualRecovery := input.To == domain.StatusIngesting && len(input.From) == 1 && input.From[0] == domain.StatusManual
	if input.ProviderTaskID != nil && input.To != domain.StatusSubmitted && !manualRecovery {
		return ErrInvalidTransitionInput
	}
	if manualRecovery && input.ProviderTaskID == nil {
		return ErrInvalidTransitionInput
	}
	for _, from := range input.From {
		if from.IsTerminal() || from == input.To || from.CanTransitionTo(input.To) != nil {
			return ErrInvalidTransitionInput
		}
	}
	return nil
}

func matchesTransitionReplay(row workflowTransitionRow, input application.TransitionInput) bool {
	if input.ProviderRequestKey != nil && (row.ProviderRequestKey == nil || *row.ProviderRequestKey != *input.ProviderRequestKey) {
		return false
	}
	return true
}

func containsTransitionFrom(from []domain.Status, current domain.Status) bool {
	for _, candidate := range from {
		if candidate == current {
			return true
		}
	}
	return false
}

func appendWorkflowTransition(tx *gorm.DB, row workflowTransitionRow, from domain.Status, input application.TransitionInput, detail map[string]any) error {
	privateDetail, err := json.Marshal(detail)
	if err != nil {
		return fmt.Errorf("encode private transition detail: %w", err)
	}
	eventID := uuid.New()
	result := tx.Table("operation.operation_event").Create(map[string]any{
		"id":           eventID,
		"operation_id": row.ID,
		"from_status":  string(from),
		"to_status":    string(input.To),
		"reason":       input.Reason,
		"detail":       platformdb.JSONB(privateDetail),
	})
	if result.Error != nil {
		return fmt.Errorf("insert operation transition event: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert operation transition event: wrote %d rows", result.RowsAffected)
	}
	const topic = domain.StatusChangedTopic
	data := application.WorkflowStatusData{TargetType: *row.TargetType, Status: input.To}
	if row.BatchID != nil {
		data.BatchID = row.BatchID.String()
	}
	if row.TargetID != nil {
		data.TargetID = row.TargetID.String()
	}
	payload, err := encodeWorkflowEvent(tx, row, eventID, topic, data)
	if err != nil {
		return fmt.Errorf("encode operation status event: %w", err)
	}
	result = tx.Table("infra.outbox").Create(map[string]any{
		"id":            eventID,
		"topic":         topic,
		"partition_key": row.ProjectID.String(),
		"payload":       platformdb.JSONB(payload),
	})
	if result.Error != nil {
		return fmt.Errorf("insert operation status outbox: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert operation status outbox: wrote %d rows", result.RowsAffected)
	}
	if input.To == domain.StatusManual {
		return appendWorkflowSpecialEvent(tx, row, "glowloom.operation.manual", struct {
			Status string `json:"status"`
		}{Status: string(input.To)})
	}
	return nil
}

func appendWorkflowSpecialEvent[Data any](tx *gorm.DB, row workflowTransitionRow, topic string, data Data) error {
	eventID := uuid.New()
	payload, err := encodeWorkflowEvent(tx, row, eventID, topic, data)
	if err != nil {
		return err
	}
	result := tx.Table("infra.outbox").Create(map[string]any{
		"id":            eventID,
		"topic":         topic,
		"partition_key": row.ProjectID.String(),
		"payload":       platformdb.JSONB(payload),
	})
	if result.Error != nil {
		return fmt.Errorf("insert operation event %s: %w", topic, result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert operation event %s: wrote %d rows", topic, result.RowsAffected)
	}
	return nil
}

func encodeWorkflowEvent[Data any](tx *gorm.DB, row workflowTransitionRow, eventID uuid.UUID, topic string, data Data) ([]byte, error) {
	var project struct{ OrgID uuid.UUID }
	var recipient struct{ ConfirmedBy *uuid.UUID }
	if err := tx.Table("operation.operation").Select("confirmed_by").Where("id = ?", row.ID).Scan(&recipient).Error; err != nil {
		return nil, fmt.Errorf("read operation notification recipient: %w", err)
	}
	var owner string
	if err := tx.Table("(SELECT 1) AS _").Select("infra.runtime_owner()").Scan(&owner).Error; err != nil {
		return nil, err
	}
	var result *gorm.DB
	if owner == "execution" {
		result = tx.Table("operation.frozen_input_acceptance").
			Select("(snapshot->>'org_id')::uuid AS org_id").
			Where("operation_id = ? AND snapshot->>'project_id' = ?", row.ID, row.ProjectID.String()).
			Scan(&project)
	} else {
		result = tx.Table("workspace.project").
			Select("org_id").
			Where("id = ?", row.ProjectID).
			Scan(&project)
	}
	if result.Error != nil {
		return nil, fmt.Errorf("read workflow event organization: %w", result.Error)
	}
	if result.RowsAffected != 1 || project.OrgID == uuid.Nil {
		return nil, ErrNotFound
	}
	payload, err := json.Marshal(application.WorkflowPublication[Data]{
		WorkflowEvent: application.WorkflowEvent[uuid.UUID, Data]{
			EventID: eventID, EventType: topic, ProjectID: row.ProjectID,
			Aggregate: application.WorkflowAggregate[uuid.UUID]{Type: application.WorkflowAggregateType, ID: row.ID},
			Data:      data,
		},
		WorkflowMetadata: application.WorkflowMetadata{
			OccurredAt: time.Now().UTC(), RecipientID: recipient.ConfirmedBy,
		},
		OrgID: project.OrgID,
		Actor: application.WorkflowActor{Kind: "system"},
	})
	if err != nil {
		return nil, fmt.Errorf("encode workflow event %s: %w", topic, err)
	}
	return payload, nil
}
