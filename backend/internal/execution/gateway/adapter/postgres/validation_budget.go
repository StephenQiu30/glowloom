package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// The approved plan bounds procurement before dispatch. Unknown upstream outcomes retain their reserve.
func reserveValidation(tx *gorm.DB, budget, request uuid.UUID, bound int64) error {
	r := tx.Table("ai.validation_budget").
		Where("onboarding_id=? AND limit_micros::numeric-spent_micros-held_micros>=?", budget, bound).
		Update("held_micros", gorm.Expr("held_micros+?", bound))
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrBudget
	}
	return tx.Table("ai.validation_attempt").Create(map[string]any{
		"request_id":      request,
		"budget_id":       budget,
		"reserved_micros": bound,
	}).Error
}

func validationExists(tx *gorm.DB, request uuid.UUID) (bool, error) {
	var count int64
	err := tx.Table("ai.validation_attempt").Where("request_id=?", request).Limit(1).Count(&count).Error
	return count > 0, err
}

// Called with the request locked, after a confirmed receipt or affirmative not-sent evidence.
func closeValidation(tx *gorm.DB, request uuid.UUID, actual int64) error {
	var row struct {
		BudgetID       uuid.UUID
		ReservedMicros int64
	}
	r := tx.Table("ai.validation_attempt").
		Model(&row).
		Clauses(clause.Returning{Columns: []clause.Column{{Name: "budget_id"}, {Name: "reserved_micros"}}}).
		Where("request_id=? AND closed_at IS NULL", request).
		Updates(map[string]any{
			"actual_micros": actual,
			"closed_at":     gorm.Expr("clock_timestamp()"),
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Table("ai.validation_budget").
		Where("onboarding_id=? AND held_micros>=?", row.BudgetID, row.ReservedMicros).
		Updates(map[string]any{
			"held_micros":  gorm.Expr("held_micros-?", row.ReservedMicros),
			"spent_micros": gorm.Expr("spent_micros+?", actual),
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}
