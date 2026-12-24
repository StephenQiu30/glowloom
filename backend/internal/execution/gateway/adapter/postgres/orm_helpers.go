package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// advisoryLock acquires a PostgreSQL transaction-scoped advisory lock; GORM has no builder for pg_advisory_xact_lock.
func advisoryLock(tx *gorm.DB, key string) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", key).Error
}

func ensureAccount(tx *gorm.DB, scope uuid.UUID) error {
	return tx.Table("ai.account").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{"scope_id": scope}).Error
}

func lockAccountRow(tx *gorm.DB, scope uuid.UUID) error {
	var row struct{ ScopeID uuid.UUID }
	return tx.Table("ai.account").
		Select("scope_id").
		Where("scope_id = ?", scope).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row).Error
}

func lockRequestRow(tx *gorm.DB, id uuid.UUID) error {
	var row struct{ ID uuid.UUID }
	return tx.Table("ai.request").
		Select("id").
		Where("id = ?", id).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row).Error
}
