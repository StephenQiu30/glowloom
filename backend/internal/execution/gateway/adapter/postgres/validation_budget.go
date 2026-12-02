package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// The approved plan bounds procurement before dispatch. Unknown upstream outcomes retain their reserve.
func reserveValidation(tx *gorm.DB, budget, request uuid.UUID, bound int64) error {
	r := tx.Exec(`UPDATE ai.validation_budget SET held_micros=held_micros+? WHERE onboarding_id=? AND limit_micros::numeric-spent_micros-held_micros>=?`, bound, budget, bound)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrBudget
	}
	return tx.Exec("INSERT INTO ai.validation_attempt(request_id,budget_id,reserved_micros) VALUES(?,?,?)", request, budget, bound).Error
}

func validationExists(tx *gorm.DB, request uuid.UUID) (bool, error) {
	var exists bool
	err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.validation_attempt WHERE request_id=?)", request).Row().Scan(&exists)
	return exists, err
}

// Called with the request locked, after a confirmed receipt or affirmative not-sent evidence.
func closeValidation(tx *gorm.DB, request uuid.UUID, actual int64) error {
	var row struct {
		BudgetID       uuid.UUID
		ReservedMicros int64
	}
	r := tx.Raw("UPDATE ai.validation_attempt SET actual_micros=?,closed_at=clock_timestamp() WHERE request_id=? AND closed_at IS NULL RETURNING budget_id,reserved_micros", actual, request).Scan(&row)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Exec("UPDATE ai.validation_budget SET held_micros=held_micros-?,spent_micros=spent_micros+? WHERE onboarding_id=? AND held_micros>=?", row.ReservedMicros, actual, row.BudgetID, row.ReservedMicros)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}
