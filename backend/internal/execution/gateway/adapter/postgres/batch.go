package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// LockBatchDecision serializes confirmation and cancellation before child locks.
func LockBatchDecision(tx *gorm.DB, id uuid.UUID) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai.batch/"+id.String()).Error
}

// LockBatchRequest serializes a quote key before the batch exists.
func LockBatchRequest(ctx context.Context, tx *gorm.DB, scope uuid.UUID, key string) error {
	return tx.WithContext(ctx).Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", scope.String()+"/batch/"+key).Error
}

// BatchQuoteRecord is the immutable batch and its original public receipt.
type BatchQuoteRecord struct {
	ID, ScopeID, ActorID, ProjectID uuid.UUID
	CommandKey, InputHash           string
	Quotes, Response                []byte
}

// ReadBatchQuote checks the actor and project binding before exposing the child quotes.
func ReadBatchQuote(ctx context.Context, tx *gorm.DB, id, scope, project, actor uuid.UUID) ([]byte, bool, error) {
	var row struct{ Quotes []byte }
	q := tx.WithContext(ctx).Table("ai.batch").Select("quotes").
		Where("id = ? AND scope_id = ? AND project_id = ? AND actor_id = ?", id, scope, project, actor).Find(&row)
	return row.Quotes, q.RowsAffected == 1, q.Error
}

// ReadBatchReplay reads the receipt under the original scope key.
func ReadBatchReplay(ctx context.Context, tx *gorm.DB, scope uuid.UUID, key string) (BatchQuoteRecord, bool, error) {
	var row BatchQuoteRecord
	q := tx.WithContext(ctx).Table("ai.batch").Select("actor_id", "project_id", "input_hash", "quotes", "response").
		Where("scope_id = ? AND command_key = ?", scope, key).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// SaveBatchQuote persists the batch together with its already-frozen children.
func SaveBatchQuote(ctx context.Context, tx *gorm.DB, row BatchQuoteRecord) error {
	return tx.WithContext(ctx).Table("ai.batch").Create(map[string]any{
		"id": row.ID, "scope_id": row.ScopeID, "actor_id": row.ActorID, "project_id": row.ProjectID,
		"command_key": row.CommandKey, "input_hash": row.InputHash,
		"quotes": gorm.Expr("?::jsonb", string(row.Quotes)), "response": gorm.Expr("?::jsonb", string(row.Response)),
	}).Error
}

// BatchDecisionRecord is the immutable result of confirming the selected batch children.
type BatchDecisionRecord struct {
	ActorID               uuid.UUID
	CommandKey, InputHash string
	Response              []byte
}

// ReadBatchDecision reads the confirmation receipt inside the batch decision lock.
func ReadBatchDecision(ctx context.Context, tx *gorm.DB, id uuid.UUID) (BatchDecisionRecord, bool, error) {
	var row BatchDecisionRecord
	q := tx.WithContext(ctx).Table("ai.batch_decision").Select("actor_id", "command_key", "input_hash", "response").
		Where("batch_id = ?", id).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// SaveBatchDecision records exactly which confirmation succeeded.
func SaveBatchDecision(ctx context.Context, tx *gorm.DB, id uuid.UUID, row BatchDecisionRecord) error {
	return tx.WithContext(ctx).Table("ai.batch_decision").Create(map[string]any{
		"batch_id": id, "actor_id": row.ActorID, "command_key": row.CommandKey,
		"input_hash": row.InputHash, "response": gorm.Expr("?::jsonb", string(row.Response)),
	}).Error
}
