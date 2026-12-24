package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// RunLimit reads a live caller-owned authorization, after account locking and before new funds admission.
type RunLimit func(context.Context, *gorm.DB, uuid.UUID) (*int64, error)

// WithRunLimit binds a worker's current approved limit. It grants no scope or send authority.
func (s *Store) WithRunLimit(limit RunLimit) *Store {
	bound := *s
	bound.runLimit = limit
	return &bound
}
func (s *Store) syncRunLimit(ctx context.Context, tx *gorm.DB, call *domain.Call) error {
	if s.runLimit == nil || call.Run == uuid.Nil {
		return nil
	}
	approved, err := s.runLimit(ctx, tx, call.Run)
	if err != nil {
		return err
	}
	// Wallet-backed runs still pass account, member and project admission.
	if approved == nil {
		call.Run = uuid.Nil
		return nil
	}
	limit := *approved
	if limit < 0 {
		return domain.ErrBudget
	}
	if err := tx.Table("ai.budget").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"scope_id":      call.Scope,
			"id":            call.Run,
			"limit_credits": limit,
		}).Error; err != nil {
		return err
	}
	result := tx.Table("ai.budget").
		Where("scope_id = ? AND id = ? AND held + spent <= ?", call.Scope, call.Run, limit).
		Update("limit_credits", limit)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return domain.ErrBudget
	}
	return nil
}

// BudgetExceedsAllowance reports whether the scope's held and spent credits
// exceed a proposed allowance. An uninitialized budget has no commitment.
func BudgetExceedsAllowance(ctx context.Context, tx *gorm.DB, scope, budget uuid.UUID, credits int64) (bool, error) {
	var n int64
	err := tx.WithContext(ctx).Table("ai.budget").
		Where("scope_id = ? AND id = ? AND held + spent > ?", scope, budget, credits).Count(&n).Error
	return n != 0, err
}
