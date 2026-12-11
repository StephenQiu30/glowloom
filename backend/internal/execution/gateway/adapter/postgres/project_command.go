package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ProjectCommandReceipt is the input identity and response of an idempotent project command.
type ProjectCommandReceipt struct {
	InputHash string
	Response  []byte
}

// LockProjectCommand serializes a command key even before its receipt exists.
// PostgreSQL transaction advisory locks cover that pre-insert interval.
func LockProjectCommand(ctx context.Context, tx *gorm.DB, actor, command uuid.UUID) error {
	return tx.WithContext(ctx).Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", actor.String()+command.String()).Error
}

// ReadProjectCommand returns the original receipt for an actor and command key.
func ReadProjectCommand(ctx context.Context, tx *gorm.DB, actor, command uuid.UUID) (ProjectCommandReceipt, bool, error) {
	var row ProjectCommandReceipt
	q := tx.WithContext(ctx).Table("ai.project_command").Select("input_hash", "response").
		Where("actor_id = ? AND command_key = ?", actor, command).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// SaveProjectCommand writes the receipt in the same transaction as the command.
func SaveProjectCommand(ctx context.Context, tx *gorm.DB, actor, command uuid.UUID, hash string, response []byte) error {
	return tx.WithContext(ctx).Table("ai.project_command").Create(map[string]any{
		"actor_id": actor, "command_key": command, "input_hash": hash, "response": gorm.Expr("?::jsonb", string(response)),
	}).Error
}

// LockCreation serializes creation state transitions on the original record.
func LockCreation(ctx context.Context, tx *gorm.DB, id uuid.UUID) error {
	var row struct{ ID uuid.UUID }
	return tx.WithContext(ctx).Table("ai.creation").Select("id").Where("id = ?", id).
		Clauses(clause.Locking{Strength: "UPDATE"}).Find(&row).Error
}

// CloseQuotedCreation closes an original creation if it is still quoted.
func CloseQuotedCreation(ctx context.Context, tx *gorm.DB, id uuid.UUID) error {
	return tx.WithContext(ctx).Table("ai.creation").Where("id = ? AND state = ?", id, "quoted").
		Update("state", "closed").Error
}
