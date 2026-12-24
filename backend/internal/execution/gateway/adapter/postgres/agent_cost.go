package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// BindAgentIntent attaches an existing run-owned request to its original Agent receipt.
func BindAgentIntent(ctx context.Context, tx *gorm.DB, receipt, request uuid.UUID) (bool, error) {
	// Copies the immutable run from the admitted request and
	// leaves no binding for an absent or unscoped request.
	var req struct {
		RunID *uuid.UUID
	}
	q := tx.WithContext(ctx).Table("ai.request").
		Select("run_id").
		Where("id = ? AND run_id IS NOT NULL", request).
		Scan(&req)
	if q.Error != nil {
		return false, q.Error
	}
	if q.RowsAffected == 1 && req.RunID != nil {
		if err := tx.WithContext(ctx).Table("ai.agent_intent").
			Clauses(clause.OnConflict{DoNothing: true}).
			Create(map[string]any{
				"receipt_id":  receipt,
				"request_id":  request,
				"root_run_id": *req.RunID,
			}).Error; err != nil {
			return false, err
		}
	}
	var count int64
	err := tx.WithContext(ctx).Table("ai.agent_intent").Where("receipt_id = ? AND request_id = ?", receipt, request).Count(&count).Error
	return count == 1, err
}

// AgentCostProjection supplies original billing evidence for a single run in the caller's snapshot.
func AgentCostProjection(tx *gorm.DB, run uuid.UUID) *gorm.DB {
	return tx.Table("ai.call_cost").
		Select("receipt_id, request_id, project_id, scope_id, actor_id, run_id, settlement_id, state, held_micros, charged_micros, reserved_micros").
		Where("run_id = ?", run)
}

// AgentIntentRequests returns original requests bound to the supplied Agent tool receipts.
// The receipt projection provides receipt_id and root_run_id in the same snapshot.
func AgentIntentRequests(ctx context.Context, tx, receipts *gorm.DB, run uuid.UUID, limit int) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := tx.WithContext(ctx).Table("ai.agent_intent AS binding").
		Joins("JOIN (?) AS c ON c.receipt_id = binding.receipt_id AND c.root_run_id = binding.root_run_id", receipts).
		Where("binding.root_run_id = ?", run).Order("binding.request_id").Limit(limit).Pluck("binding.request_id", &ids).Error
	return ids, err
}

// AgentImageRuns selects original image requests, including still-pending
// or failed ones. A later change in visibility must not change group identity.
func AgentImageRuns(tx *gorm.DB, actor, scope, project uuid.UUID) *gorm.DB {
	return tx.Table("ai.request").Select("run_id").
		Where("actor_id=? AND scope_id=? AND project_id=? AND run_id IS NOT NULL AND contract->>'capability'='image.generate'", actor, scope, project)
}
