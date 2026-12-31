package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// RecoverStale closes an expired send window. Only a v2 grant without
// any approval can release funds. Authorized sends need supplier evidence.
func (s *Store) RecoverStale(ctx context.Context, id uuid.UUID) (time.Time, error) {
	var next time.Time
	if closed, err := s.resolveUnclaimedGrant(ctx, id, nil); err != nil || closed {
		return next, err
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			State    string
			Deadline time.Time
			Now      time.Time
		}
		q := tx.Table("ai.request").
			Select("state, deadline, clock_timestamp() AS now").
			Where("id = ?", id).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		if row.State != "sending" {
			return nil
		}
		// The sender has up to 15 seconds after its deadline to commit a receipt.
		until := row.Deadline.Add(15 * time.Second)
		if row.Now.Before(until) {
			next = until
			return nil
		}
		q = tx.Table("ai.attempt").
			Where("request_id = ? AND state = ? AND receipt IS NULL", id, "sending").
			Update("state", "unknown")
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			// Check whether an unconsumed queued claim ('ready') still belongs to ai.execute.
			// If no attempt row exists at all (e.g., an abandoned external dispatch), transition
			// ai.request to 'unknown' so held credits can never remain deadlocked forever.
			var readyCount int64
			if err := tx.Table("ai.attempt").
				Where("request_id = ? AND state = ?", id, "ready").
				Count(&readyCount).Error; err != nil {
				return err
			}
			if readyCount > 0 {
				return nil
			}
		}
		return tx.Table("ai.request").
			Where("id = ? AND state = ?", id, "sending").
			Updates(map[string]any{
				"state":      "unknown",
				"updated_at": gorm.Expr("clock_timestamp()"),
			}).Error
	})
	return next, err
}

// ReadProjectResult is an internal project-authorized projection source. Raw SDK
// receipt endpoints use Read, which additionally restricts consumer visibility.
func (s *Store) ReadProjectResult(ctx context.Context, scope, project, id uuid.UUID) (domain.Record, error) {
	var out domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if project == uuid.Nil {
			return domain.ErrForbidden
		}
		if err := s.check(ctx, tx, scope, project, false); err != nil {
			return err
		}
		// A request is 'sending' both before and after the worker claims it.
		// Only the latest live attempt can distinguish these two stages.
		var queued bool
		q := tx.Table("ai.request AS r").
			Select(`CASE WHEN r.state = 'sending' THEN COALESCE((
				SELECT a.state = 'ready' FROM ai.attempt a WHERE a.request_id = r.id
				ORDER BY a.number DESC LIMIT 1), false) ELSE false END`).
			Joins("JOIN ai.creation c ON c.id = r.id").
			Where("r.id = ? AND r.scope_id = ? AND r.project_id = ? AND c.project_id = ?",
				id, scope, project, project).
			Scan(&queued)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrForbidden
		}
		var err error
		out, err = scanRecord(tx, id)
		out.Queued = queued && out.State == "sending"
		return err
	})
	return out, err
}
