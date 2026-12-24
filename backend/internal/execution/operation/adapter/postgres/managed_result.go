package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// SaveManagedResult validates the original dispatch before persisting evidence.
func (s *Store) SaveManagedResult(ctx context.Context, input application.ManagedResult) error {
	if input.Validate() != nil {
		return application.ErrInvalidProviderCall
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return err
	}
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var present int
		i := input.Identity
		r := tx.Table("operation.operation op").
			Select("1").
			Joins("JOIN operation.provider_call c ON c.operation_id = op.id AND c.project_id = op.project_id").
			Where("op.id = ? AND op.project_id = ? AND op.model_profile_version_id = ? AND op.price_rule_version_id = ? AND op.provider_request_key = ?",
				i.OperationID, i.ProjectID, i.ModelProfileVersionID, i.PriceRuleVersionID, i.RequestKey).
			Where("c.action = ? AND c.attempt = 1 AND c.dispatch_started_at IS NOT NULL AND NOT c.is_delete AND NOT op.is_delete", "submit").
			Where("op.status IN ?", []string{"submitting", "submitted", "unknown", "reconciling", "manual", "succeeded", "ingesting"}).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "op"}}).
			Scan(&present)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrProviderCallConflict
		}
		var previous struct{ Result platformdb.JSONB }
		r = tx.Table("operation.provider_result").
			Select("result").
			Where("operation_id = ?", i.OperationID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&previous)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			var saved application.ManagedResult
			if json.Unmarshal(previous.Result, &saved) != nil || saved.Identity != i {
				return application.ErrProviderCallConflict
			}
			if jsonEqual(previous.Result, raw) {
				return nil
			}
			if saved.State != application.ManagedResultAccepted || input.State != "succeeded" || saved.TaskID != input.TaskID {
				return application.ErrProviderCallConflict
			}
			return tx.Table("operation.provider_result").
				Where("operation_id = ?", i.OperationID).
				Updates(map[string]any{
					"result":      platformdb.JSONB(raw),
					"update_time": gorm.Expr("now()"),
				}).Error
		}
		return tx.Table("operation.provider_result").Create(map[string]any{
			"operation_id": i.OperationID,
			"result":       platformdb.JSONB(raw),
		}).Error
	})
}

// ReadManagedResult returns private evidence only when its full identity matches.
func (s *Store) ReadManagedResult(ctx context.Context, i application.ProviderDispatchIdentity) (*application.ManagedResult, error) {
	if i.Validate() != nil {
		return nil, application.ErrInvalidProviderCall
	}
	var row struct{ Result platformdb.JSONB }
	r := s.db.WithContext(ctx).Table("operation.provider_result").
		Select("result").
		Where("operation_id = ?", i.OperationID).
		Scan(&row)
	if r.Error != nil {
		return nil, fmt.Errorf("read managed result: %w", r.Error)
	}
	if r.RowsAffected == 0 {
		return nil, nil
	}
	var result application.ManagedResult
	if json.Unmarshal(row.Result, &result) != nil || result.Validate() != nil || result.Identity != i {
		return nil, application.ErrProviderCallConflict
	}
	return &result, nil
}

// IngestManagedText copies durable provider output to the project candidate table.
func (s *Store) IngestManagedText(ctx context.Context, i application.ProviderDispatchIdentity) error {
	return s.ingestManagedText(ctx, i, nil)
}

// IngestOriginalText writes only while the same accepted recovery remains authorized.
func (s *Store) IngestOriginalText(ctx context.Context, i application.ProviderDispatchIdentity, d application.WorkflowControlDelivery) error {
	if d.TargetID != i.OperationID || d.ProjectID != i.ProjectID {
		return application.ErrInvalidWorkflowControl
	}
	return s.ingestManagedText(ctx, i, &d)
}

func (s *Store) ingestManagedText(ctx context.Context, i application.ProviderDispatchIdentity, d *application.WorkflowControlDelivery) error {
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if d != nil {
			source, err := s.lockOriginalDelivery(tx, *d)
			if err != nil {
				return err
			}
			if source.ProviderDispatchIdentity != i || source.Capability != "text.generate" {
				return application.ErrProviderCallConflict
			}
		} else {
			if err := s.requireWorker(tx, i.OperationID, true); err != nil {
				return err
			}
			var source struct{ Status domain.Status }
			read := tx.Table("operation.operation").
				Select("status").
				Where("id = ? AND project_id = ? AND capability = ? AND NOT is_delete", i.OperationID, i.ProjectID, "text.generate").
				Clauses(clause.Locking{Strength: "UPDATE"}).
				Scan(&source)
			if read.Error != nil {
				return read.Error
			}
			if read.RowsAffected != 1 || source.Status != domain.StatusIngesting {
				return application.ErrProviderCallConflict
			}
		}
		result, err := s.withDB(tx).ReadManagedResult(ctx, i)
		if err != nil {
			return err
		}
		if result == nil || result.State != application.ManagedResultSucceeded || result.Text == "" {
			return application.ErrProviderCallConflict
		}
		payload, err := json.Marshal(map[string]string{"text": result.Text})
		if err != nil {
			return err
		}
		var previous struct{ Payload platformdb.JSONB }
		r := tx.Table("operation.operation_output").
			Select("json_payload AS payload").
			Where("operation_id = ? AND seq_no = 1 AND NOT is_delete", i.OperationID).
			Scan(&previous)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if !jsonEqual(previous.Payload, payload) {
				return application.ErrProviderCallConflict
			}
			return nil
		}
		return tx.Table("operation.operation_output").Create(map[string]any{
			"id":                uuid.New(),
			"project_id":        i.ProjectID,
			"operation_id":      i.OperationID,
			"seq_no":            1,
			"kind":              "json",
			"json_payload":      platformdb.JSONB(payload),
			"moderation_status": "passed",
		}).Error
	})
}
