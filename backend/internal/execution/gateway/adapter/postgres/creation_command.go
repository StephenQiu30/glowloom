package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// AllAttemptsNotSent requires explicit non-delivery for every attempt, including
// fallback routes. Missing attempts or a provider receipt are not proof.
func AllAttemptsNotSent(ctx context.Context, tx *gorm.DB, request uuid.UUID) (bool, error) {
	var unsent bool
	err := tx.WithContext(ctx).Table("ai.attempt").
		Select("COALESCE(bool_and(state = ? AND receipt IS NULL), false)", "not_sent").
		Where("request_id = ?", request).Scan(&unsent).Error
	return unsent, err
}

// QuotesMatchRun verifies the immutable execution origin for every selected quote.
func QuotesMatchRun(ctx context.Context, tx *gorm.DB, ids []uuid.UUID, run uuid.UUID, origin string) (bool, error) {
	if len(ids) == 0 {
		return false, nil
	}
	var n int64
	err := tx.WithContext(ctx).Table("ai.quote").
		Where("id IN ? AND contract->>'Run' = ? AND contract->>'Origin' = ?", ids, run.String(), origin).Count(&n).Error
	return n == int64(len(ids)), err
}

// LockCreationRequest serializes admission before the creation row exists.
func LockCreationRequest(ctx context.Context, tx *gorm.DB, scope uuid.UUID, key string) error {
	return advisoryLock(tx.WithContext(ctx), scope.String()+"/creation/"+key)
}

// ReadCreationReplay loads the frozen response associated with the original quote key.
func ReadCreationReplay(ctx context.Context, tx *gorm.DB, scope uuid.UUID, key string) (Creation, bool, error) {
	var row Creation
	q := tx.WithContext(ctx).Table("ai.creation AS c").Select("c.id, c.actor_id, c.project_id, c.presentation, c.input_hash").
		Joins("JOIN ai.quote q ON q.id = c.id").
		Where("q.scope_id = ? AND q.idempotency_key = ?", scope, "creation/"+key).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// EnsureCreationSlot initializes an editor slot without disturbing its current intent.
func EnsureCreationSlot(ctx context.Context, tx *gorm.DB, actor, project uuid.UUID, owner string) error {
	return tx.WithContext(ctx).Table("ai.creation_slot").Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{"actor_id": actor, "project_id": project, "owner_key": owner}).Error
}

// SaveCreation freezes the source and public receipt in the quote's transaction.
func SaveCreation(ctx context.Context, tx *gorm.DB, row Creation) error {
	return tx.WithContext(ctx).Table("ai.creation").Create(map[string]any{
		"id": row.ID, "scope_id": row.ScopeID, "actor_id": row.ActorID, "project_id": row.ProjectID,
		"owner_key": row.OwnerKey, "epoch": row.Epoch, "source": gorm.Expr("?::jsonb", string(row.Source)),
		"draft": gorm.Expr("?::jsonb", string(row.Draft)), "presentation": gorm.Expr("?::jsonb", string(row.Presentation)),
		"actor": gorm.Expr("?::jsonb", string(row.Actor)), "input_hash": row.InputHash, "confirm_key": row.ConfirmKey,
	}).Error
}

// AssignCreationSlot binds the new intent to its locked slot.
func AssignCreationSlot(ctx context.Context, tx *gorm.DB, actor, project uuid.UUID, owner string, id uuid.UUID, epoch int64) error {
	return creationSlot(ctx, tx, actor, project, owner).Updates(map[string]any{"epoch": epoch, "creation_id": id}).Error
}

// QuoteExpired compares against the database clock after queue admission.
func QuoteExpired(ctx context.Context, tx *gorm.DB, id uuid.UUID) (bool, error) {
	var expired bool
	err := tx.WithContext(ctx).Table("ai.quote").Select("expires_at <= clock_timestamp()").
		Where("id = ?", id).Row().Scan(&expired)
	return expired, err
}

// AcceptCreation marks the creation accepted in the same transaction as its hold and wakeup.
func AcceptCreation(ctx context.Context, tx *gorm.DB, id uuid.UUID) error {
	return tx.WithContext(ctx).Table("ai.creation").Where("id = ?", id).Update("state", "accepted").Error
}

// CreationWork binds a persisted request to its frozen worker authority.
type CreationWork struct {
	ID, ScopeID        uuid.UUID
	Actor, WorkerProof []byte
}

// ReadCreationWork returns the original, authorized task data.
func ReadCreationWork(ctx context.Context, tx *gorm.DB, id uuid.UUID) (CreationWork, error) {
	var row CreationWork
	err := tx.WithContext(ctx).Table("ai.job AS j").Select("j.request_id AS id, r.scope_id, j.actor, j.worker_proof").
		Joins("JOIN ai.request r ON r.id = j.request_id").Where("j.request_id = ?", id).Find(&row).Error
	return row, err
}

// LatestSendingAttempt locates the uncertain attempt without initiating another send.
func LatestSendingAttempt(ctx context.Context, tx *gorm.DB, id uuid.UUID) (uuid.UUID, error) {
	var row struct{ ID uuid.UUID }
	err := tx.WithContext(ctx).Table("ai.attempt").Select("id").Where("request_id = ? AND state = ?", id, "sending").
		Order("number DESC").Limit(1).Find(&row).Error
	return row.ID, err
}

// ReadRequestDeadline returns the deadline fixed by the original admission.
func ReadRequestDeadline(ctx context.Context, tx *gorm.DB, id uuid.UUID) (time.Time, error) {
	var deadline time.Time
	err := tx.WithContext(ctx).Table("ai.request").Select("deadline").Where("id = ?", id).Row().Scan(&deadline)
	return deadline, err
}
