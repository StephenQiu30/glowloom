package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// LoadWorkflowOperation obtains one consistent workflow snapshot without
// putting a provider credential or signed result URL in Workflow history.
func (s *Store) LoadWorkflowOperation(ctx context.Context, operationID uuid.UUID) (application.WorkflowOperation, error) {
	if s == nil || s.db == nil {
		return application.WorkflowOperation{}, ErrUnavailable
	}
	if operationID == uuid.Nil {
		return application.WorkflowOperation{}, ErrNotFound
	}
	var loaded application.WorkflowOperation
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireWorker(tx, operationID, false); err != nil {
			return err
		}
		var row struct {
			Operation          operationRow `gorm:"embedded"`
			ProviderRequestKey *string
		}
		result := tx.Table("operation.operation").
			Select(`id, project_id, batch_id, target_type, target_id, target_key,
				target_version_no, capability, mode, model_profile_version_id,
				price_rule_version_id, params, output_count, input_hash, origin,
				status, quote_micros, quote_detail, quote_expires_at, reused_from_id,
				force_regenerate, reservation_id, confirmed_at, settled_micros,
				region, create_time, provider_request_key`).
			Where("id = ? AND NOT is_delete", operationID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("read workflow operation: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrNotFound
		}
		loaded.Operation = row.Operation.domain()
		if err := loaded.Operation.Validate(); err != nil {
			return fmt.Errorf("validate workflow operation: %w", err)
		}
		if !loaded.Operation.Status.IsTerminal() {
			if s.workflowBilling == nil {
				return ErrUnavailable
			}
			billing := s.workflowBilling(tx)
			if billing == nil {
				return ErrUnavailable
			}
			if err := billing.CheckOperationCreditFreeze(ctx, operationID); err != nil {
				return err
			}
		}
		loaded.ProviderRequestKey = "operation/" + operationID.String()
		if row.ProviderRequestKey != nil {
			loaded.ProviderRequestKey = *row.ProviderRequestKey
		}
		if loaded.Operation.ReusedFromID == nil {
			if err := s.loadWorkflowModel(ctx, tx, &loaded); err != nil {
				return err
			}
		}
		var inputs []operationInputRow
		result = tx.Table("operation.operation_input").
			Select("id, operation_id, seq_no, role, ref_type, ref_id, ref_version, text_value, media_asset_id, mask_asset_id").
			Where("operation_id = ? AND NOT is_delete", operationID).
			Order("seq_no").
			Scan(&inputs)
		if result.Error != nil {
			return fmt.Errorf("read frozen workflow inputs: %w", result.Error)
		}
		loaded.Inputs = make([]domain.OperationInput, 0, len(inputs))
		for _, input := range inputs {
			value := input.domain()
			if err := value.Validate(); err != nil {
				return fmt.Errorf("validate frozen workflow input: %w", err)
			}
			loaded.Inputs = append(loaded.Inputs, value)
		}
		var outputs []struct {
			ID               uuid.UUID
			SeqNo            int32
			Kind             string
			MediaAssetID     *uuid.UUID
			JSONPayload      []byte
			ModerationStatus string
			ModerationReason *string
		}
		result = tx.Table("operation.operation_output").
			Select("id, seq_no, kind, media_asset_id, json_payload, moderation_status, moderation_reason").
			Where("operation_id = ? AND project_id = ? AND NOT is_delete", operationID, loaded.Operation.ProjectID).
			Order("seq_no").
			Scan(&outputs)
		if result.Error != nil {
			return fmt.Errorf("read workflow outputs: %w", result.Error)
		}
		loaded.Outputs = make([]application.WorkflowOutput, 0, len(outputs))
		for _, output := range outputs {
			loaded.Outputs = append(loaded.Outputs, application.WorkflowOutput{
				ID: output.ID, SeqNo: output.SeqNo, Kind: output.Kind,
				MediaAssetID: output.MediaAssetID, JSONPayload: json.RawMessage(output.JSONPayload),
				ModerationStatus: mediadomain.ModerationStatus(output.ModerationStatus), ModerationReason: output.ModerationReason,
			})
		}
		var latest struct{ ProviderTaskID *string }
		result = tx.Table("operation.operation_event").
			Select("detail ->> 'provider_task_id' AS provider_task_id").
			Where("operation_id = ? AND detail ? 'provider_task_id' AND NOT is_delete", operationID).
			Order("create_time DESC, id DESC").
			Limit(1).
			Scan(&latest)
		if result.Error != nil {
			return fmt.Errorf("read workflow provider task: %w", result.Error)
		}
		if err := tx.Table("operation.provider_call").
			Select("COALESCE(MAX(attempt), 0)").
			Where("operation_id = ? AND action = ? AND NOT is_delete", operationID, "query").
			Scan(&loaded.LastQueryAttempt).Error; err != nil {
			return err
		}
		loaded.ProviderTaskID = latest.ProviderTaskID
		return nil
	})
	if err != nil {
		return application.WorkflowOperation{}, fmt.Errorf("load workflow operation transaction: %w", err)
	}
	return loaded, nil
}

func (s *Store) loadWorkflowModel(ctx context.Context, tx *gorm.DB, loaded *application.WorkflowOperation) error {
	versionID := loaded.Operation.ModelProfileVersionID
	if versionID == nil {
		if loaded.Operation.Origin == "upload" {
			return nil
		}
		return application.ErrWorkflowModelUnavailable
	}
	if s.workflowModels == nil {
		return ErrUnavailable
	}
	reader := s.workflowModels(tx)
	if reader == nil {
		return ErrUnavailable
	}
	model, err := reader.ReadFrozenWorkflowModel(ctx, *versionID, loaded.Operation.PriceRuleVersionID)
	if err != nil {
		return err
	}
	if model == nil {
		return application.ErrWorkflowModelUnavailable
	}
	loaded.Provider, loaded.PriceUnit = model.Provider, model.PriceUnit
	return nil
}
