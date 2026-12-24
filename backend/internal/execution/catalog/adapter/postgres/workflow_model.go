package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
)

// ReadFrozenWorkflowModel resolves the stored model and optional price in the
// caller's worker transaction. It returns nil if either required version is gone.
func (s *Store) ReadFrozenWorkflowModel(ctx context.Context, modelVersionID uuid.UUID, priceVersionID *uuid.UUID) (*application.WorkflowModel, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return nil, err
	}
	var row struct {
		application.WorkflowProvider `gorm:"embedded"`
		PriceUnit                    string
	}
	read := tx.Table("catalog.model_profile_version AS v").
		Select("p.key AS provider_key, p.adapter_key, m.model_key, v.provider_model_id, COALESCE(v.limits->>'provider_endpoint','') AS endpoint_tag, v.queue, v.supports_query, v.supports_cancel, v.expected_max_ms, v.moderation, price.unit AS price_unit").
		Joins("JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("LEFT JOIN catalog.price_rule_version AS price ON price.id = ? AND price.model_profile_id = m.id AND NOT price.is_delete", priceVersionID).
		Where("v.id = ? AND NOT v.is_delete AND NOT m.is_delete AND NOT p.is_delete AND (? OR price.id IS NOT NULL)", modelVersionID, priceVersionID == nil).
		Scan(&row)
	if read.Error != nil {
		return nil, fmt.Errorf("read frozen workflow model: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return nil, nil
	}
	return &application.WorkflowModel{Provider: row.WorkflowProvider, PriceUnit: row.PriceUnit}, nil
}
