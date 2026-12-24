package postgres

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ErrInvalidFinalizationInput means the operation cannot be closed safely.
var ErrInvalidFinalizationInput = application.ErrInvalidFinalizationInput

// PrepareFinalizationInTransaction locks and validates the operation before
// its reservation is settled. Keep the returned transaction open through
// billing settlement and FinalizeInTransaction.
func (s *Store) PrepareFinalizationInTransaction(ctx context.Context, tx *gorm.DB, input application.FinalizeInput) (application.FinalizePreparation, error) {
	if s == nil || s.db == nil || tx == nil {
		return application.FinalizePreparation{}, ErrUnavailable
	}
	if err := validateFinalizationInput(input); err != nil {
		return application.FinalizePreparation{}, err
	}
	if input.FailureCode == "execution_authority_revoked" {
		if err := s.requireRevoked(tx.WithContext(ctx), input.OperationID); err != nil {
			return application.FinalizePreparation{}, err
		}
	}
	if input.To == domain.StatusCompleted {
		if err := s.requireWorker(tx, input.OperationID, true); err != nil {
			return application.FinalizePreparation{}, err
		}
	}
	var row struct {
		ProjectID     uuid.UUID
		ReservationID *uuid.UUID
		Status        string
		SettledMicros *int64
	}
	result := tx.WithContext(ctx).Table("operation.operation").
		Select("project_id, reservation_id, status, settled_micros").
		Where("id = ? AND NOT is_delete", input.OperationID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if result.Error != nil {
		return application.FinalizePreparation{}, fmt.Errorf("lock operation for finalization: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.FinalizePreparation{}, ErrNotFound
	}
	preparation := application.FinalizePreparation{ProjectID: row.ProjectID, SettledMicros: row.SettledMicros}
	if row.ReservationID == nil || *row.ReservationID == uuid.Nil {
		return application.FinalizePreparation{}, ErrInvalidFinalizationInput
	}
	preparation.ReservationID = *row.ReservationID
	current := domain.Status(row.Status)
	if current == input.To {
		if row.SettledMicros == nil {
			return application.FinalizePreparation{}, ErrTransitionConflict
		}
		preparation.AlreadyFinalized = true
		return preparation, nil
	}
	if row.SettledMicros != nil || !containsTransitionFrom(input.From, current) {
		return application.FinalizePreparation{}, ErrTransitionConflict
	}
	if err := current.CanTransitionTo(input.To); err != nil && !revocationFinalization(input, current) {
		return application.FinalizePreparation{}, err
	}
	return preparation, nil
}

// FinalizeInTransaction completes the operation after billing settles its
// reservation in the same caller-owned transaction. The caller rolls back the
// entire transaction on any returned error.
func (s *Store) FinalizeInTransaction(ctx context.Context, tx *gorm.DB, input application.FinalizeInput) error {
	preparation, err := s.PrepareFinalizationInTransaction(ctx, tx, input)
	if err != nil {
		return err
	}
	if preparation.AlreadyFinalized {
		if preparation.SettledMicros == nil || *preparation.SettledMicros != input.SettledMicros {
			return ErrTransitionConflict
		}
		return nil
	}
	var row workflowTransitionRow
	result := tx.WithContext(ctx).Table("operation.operation").
		Select("id, project_id, batch_id, target_type, target_id, status, provider_request_key").
		Where("id = ? AND NOT is_delete", input.OperationID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if result.Error != nil {
		return fmt.Errorf("read operation finalization metadata: %w", result.Error)
	}
	if result.RowsAffected != 1 || row.TargetType == nil || *row.TargetType == "" {
		return ErrInvalidFinalizationInput
	}
	from := domain.Status(row.Status)
	var failureCode *string
	if input.FailureCode != "" {
		v := input.FailureCode
		failureCode = &v
	}
	result = tx.WithContext(ctx).Table("operation.operation").
		Where("id = ? AND status = ? AND settled_micros IS NULL AND NOT is_delete", input.OperationID, row.Status).
		Updates(map[string]any{
			"status":         string(input.To),
			"settled_micros": input.SettledMicros,
			"finished_at":    gorm.Expr("now()"),
			"failure_code":   failureCode,
			"retryable":      input.Retryable,
			"update_time":    gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("finalize workflow operation: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return ErrTransitionConflict
	}
	transition := application.TransitionInput{
		OperationID: input.OperationID, From: input.From, To: input.To, Reason: input.Reason,
	}
	detail := map[string]any{"settled_micros": input.SettledMicros}
	if input.FailureCode != "" {
		detail["failure_code"] = input.FailureCode
	}
	if err := appendWorkflowTransition(tx.WithContext(ctx), row, from, transition, detail); err != nil {
		return err
	}
	if input.To == domain.StatusCompleted {
		var validation struct {
			ReleaseID    uuid.UUID
			CredentialID uuid.UUID
			Mode         string
			InputDigest  string
			OperationID  uuid.UUID
		}
		found := tx.WithContext(ctx).Table("operation.operation AS op").
			Select("b.release_id, cb.credential_id, op.mode, op.input_hash AS input_digest, op.id AS operation_id").
			Joins("JOIN operation.provider_trial AS trial ON trial.operation_id = op.id").
			Joins("JOIN operation.provider_binding AS b ON b.operation_id = op.id").
			Joins("JOIN operation.provider_credential_binding AS cb ON cb.operation_id = op.id").
			Joins("JOIN operation.provider_result AS result ON result.operation_id = op.id AND result.result->>'state' = 'succeeded'").
			Where("op.id = ?", input.OperationID).
			Scan(&validation)
		if found.Error != nil {
			return found.Error
		}
		if found.RowsAffected == 1 {
			if err := tx.WithContext(ctx).Table("catalog.model_validation").
				Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "operation_id"}}, DoNothing: true}).
				Create(map[string]any{
					"id":              uuid.New(),
					"release_id":      validation.ReleaseID,
					"credential_id":   validation.CredentialID,
					"adapter_version": "ai-provider-v1",
					"mode":            validation.Mode,
					"input_digest":    validation.InputDigest,
					"operation_id":    validation.OperationID,
					"status":          "succeeded",
					"evidence":        platformdb.JSONB(`{"kind":"real_provider"}`),
					"completed_at":    gorm.Expr("now()"),
				}).Error; err != nil {
				return err
			}
		}
	}
	if err := appendWorkflowTerminalEvent(tx.WithContext(ctx), row, input); err != nil {
		return err
	}
	return nil
}

func validateFinalizationInput(input application.FinalizeInput) error {
	if input.OperationID == uuid.Nil || len(input.From) == 0 || len(input.From) > 8 ||
		!input.To.IsTerminal() || input.To == domain.StatusExpired || input.SettledMicros < 0 ||
		len(input.Reason) > 128 || len(input.FailureCode) > 128 ||
		strings.TrimSpace(input.FailureCode) != input.FailureCode ||
		(input.To != domain.StatusFailed && input.FailureCode != "") ||
		(input.To == domain.StatusFailed && input.FailureCode == "") {
		return ErrInvalidFinalizationInput
	}
	for _, from := range input.From {
		if from.IsTerminal() || from == input.To || (from.CanTransitionTo(input.To) != nil && !revocationFinalization(input, from)) {
			return ErrInvalidFinalizationInput
		}
	}
	return nil
}

func appendWorkflowTerminalEvent(tx *gorm.DB, row workflowTransitionRow, input application.FinalizeInput) error {
	var topic string
	switch input.To {
	case domain.StatusCompleted:
		topic = "glowloom.operation.completed"
	case domain.StatusFailed:
		topic = "glowloom.operation.failed"
	default:
		return nil
	}
	return appendWorkflowSpecialEvent(tx, row, topic, struct {
		Status        string `json:"status"`
		FailureCode   string `json:"failure_code,omitempty"`
		SettledMicros int64  `json:"settled_micros"`
	}{Status: string(input.To), FailureCode: input.FailureCode, SettledMicros: input.SettledMicros})
}
