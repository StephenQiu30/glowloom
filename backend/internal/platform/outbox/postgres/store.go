// Package postgres claims and acknowledges committed Outbox events.
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	application "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
)

var (
	// ErrLeaseLost means another relay claimed or completed the event.
	ErrLeaseLost = errors.New("outbox delivery lease lost")
	// ErrIndependentTransaction rejects a missing pool or caller-owned transaction.
	// A claim must commit before the relay performs any broker I/O.
	ErrIndependentTransaction = errors.New("outbox store requires an independent database pool")
)

type outboxRow struct {
	ID             uuid.UUID        `gorm:"column:id;type:uuid"`
	Topic          string           `gorm:"column:topic"`
	PartitionKey   string           `gorm:"column:partition_key"`
	Payload        platformdb.JSONB `gorm:"column:payload;type:jsonb"`
	Headers        platformdb.JSONB `gorm:"column:headers;type:jsonb"`
	CreateTime     time.Time        `gorm:"column:create_time"`
	PublishedAt    *time.Time       `gorm:"column:published_at"`
	AttemptCount   int              `gorm:"column:attempt_count"`
	NextAttemptAt  time.Time        `gorm:"column:next_attempt_at"`
	ClaimToken     *uuid.UUID       `gorm:"column:claim_token;type:uuid"`
	LeaseUntil     *time.Time       `gorm:"column:lease_until"`
	LastErrorClass *string          `gorm:"column:last_error_class"`
	DeadLetteredAt *time.Time       `gorm:"column:dead_lettered_at"`
	UpdateTime     time.Time        `gorm:"column:update_time"`
	IsDelete       bool             `gorm:"column:is_delete"`
}

func (outboxRow) TableName() string { return "infra.outbox" }

type outboxDeadLetterRow struct {
	EventID         uuid.UUID        `gorm:"column:event_id;type:uuid"`
	EventCreateTime time.Time        `gorm:"column:event_create_time"`
	Topic           string           `gorm:"column:topic"`
	PartitionKey    string           `gorm:"column:partition_key"`
	Payload         platformdb.JSONB `gorm:"column:payload;type:jsonb"`
	Headers         platformdb.JSONB `gorm:"column:headers;type:jsonb"`
	AttemptCount    int              `gorm:"column:attempt_count"`
	ErrorClass      string           `gorm:"column:error_class"`
	FailedAt        time.Time        `gorm:"column:failed_at"`
	ReplayedAt      *time.Time       `gorm:"column:replayed_at"`
}

func (outboxDeadLetterRow) TableName() string { return "infra.outbox_dead_letter" }

type outboxDeadLetterAuditRow struct {
	ID              uuid.UUID `gorm:"column:id;type:uuid"`
	EventID         uuid.UUID `gorm:"column:event_id;type:uuid"`
	EventCreateTime time.Time `gorm:"column:event_create_time"`
	OperatorID      uuid.UUID `gorm:"column:operator_id;type:uuid"`
	Reason          string    `gorm:"column:reason"`
	CreatedAt       time.Time `gorm:"column:created_at"`
}

func (outboxDeadLetterAuditRow) TableName() string { return "infra.outbox_dead_letter_audit" }

// Store persists Outbox delivery state and dead-letter audit facts.
type Store struct{ db *gorm.DB }

// NewStore constructs a PostgreSQL Outbox store.
func NewStore(db *gorm.DB) *Store { return &Store{db: db} }

// ClaimNext leases one event, committing the lease before broker I/O.
func (s *Store) ClaimNext(ctx context.Context, now time.Time, lease time.Duration) (application.Event, bool, error) {
	if lease <= 0 {
		return application.Event{}, false, fmt.Errorf("outbox lease must be positive")
	}
	if err := s.requirePool(); err != nil {
		return application.Event{}, false, err
	}
	token, err := uuid.NewV7()
	if err != nil {
		return application.Event{}, false, fmt.Errorf("create outbox lease token: %w", err)
	}
	var event application.Event
	var found bool
	nowUTC := now.UTC()
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var candidate outboxRow
		res := tx.Model(&outboxRow{}).
			Select("id, topic, partition_key, payload, headers, create_time, attempt_count").
			Where("published_at IS NULL AND dead_lettered_at IS NULL AND next_attempt_at <= ? AND (lease_until IS NULL OR lease_until <= ?) AND NOT is_delete", nowUTC, nowUTC).
			Order("next_attempt_at, create_time, id").
			Limit(1).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Scan(&candidate)
		if res.Error != nil {
			return fmt.Errorf("claim pending Outbox event: %w", res.Error)
		}
		if res.RowsAffected == 0 {
			return nil
		}
		if err := tx.Model(&outboxRow{}).
			Where("id = ? AND create_time = ?", candidate.ID, candidate.CreateTime).
			Updates(map[string]any{
				"attempt_count": gorm.Expr("attempt_count + 1"),
				"claim_token":   token,
				"lease_until":   nowUTC.Add(lease),
				"update_time":   nowUTC,
			}).Error; err != nil {
			return fmt.Errorf("claim pending Outbox event: %w", err)
		}
		found = true
		event = application.Event{
			ID:           candidate.ID.String(),
			Topic:        candidate.Topic,
			PartitionKey: candidate.PartitionKey,
			Payload:      json.RawMessage(candidate.Payload),
			CreateTime:   candidate.CreateTime,
			AttemptCount: candidate.AttemptCount + 1,
			ClaimToken:   token.String(),
		}
		if err := json.Unmarshal(candidate.Headers, &event.Headers); err != nil {
			return fmt.Errorf("decode Outbox headers: %w", err)
		}
		return nil
	})
	if err != nil {
		return application.Event{}, false, fmt.Errorf("claim pending Outbox event: %w", err)
	}
	return event, found, nil
}

// Acknowledge marks a claimed event published when the lease still belongs to this relay.
func (s *Store) Acknowledge(ctx context.Context, event application.Event, now time.Time) error {
	if err := s.requirePool(); err != nil {
		return err
	}
	nowUTC := now.UTC()
	updated := s.db.WithContext(ctx).Model(&outboxRow{}).
		Where("id = ? AND create_time = ? AND claim_token = ? AND published_at IS NULL AND dead_lettered_at IS NULL",
			event.ID, event.CreateTime.UTC(), event.ClaimToken).
		Updates(map[string]any{
			"published_at": nowUTC,
			"claim_token":  nil,
			"lease_until":  nil,
			"update_time":  nowUTC,
		})
	if updated.Error != nil {
		return fmt.Errorf("acknowledge Outbox event %s: %w", event.ID, updated.Error)
	}
	if updated.RowsAffected != 1 {
		return fmt.Errorf("acknowledge Outbox event %s: %w", event.ID, ErrLeaseLost)
	}
	return nil
}

// Retry schedules delivery. A zero limit keeps a broker outage from exhausting the event.
func (s *Store) Retry(ctx context.Context, event application.Event, errorClass string, maxAttempts int, nextAttempt time.Time, now time.Time) (bool, error) {
	if maxAttempts < 0 || errorClass == "" {
		return false, fmt.Errorf("invalid Outbox retry policy")
	}
	if err := s.requirePool(); err != nil {
		return false, err
	}
	dead := false
	nowUTC := now.UTC()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current outboxRow
		row := tx.Model(&outboxRow{}).
			Select("id, create_time, topic, partition_key, payload, headers, attempt_count").
			Where("id = ? AND create_time = ? AND claim_token = ? AND published_at IS NULL AND dead_lettered_at IS NULL",
				event.ID, event.CreateTime.UTC(), event.ClaimToken).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&current)
		if row.Error != nil {
			return fmt.Errorf("lock failed Outbox event: %w", row.Error)
		}
		if row.RowsAffected != 1 {
			return ErrLeaseLost
		}
		if maxAttempts > 0 && current.AttemptCount >= maxAttempts {
			dl := outboxDeadLetterRow{
				EventID:         current.ID,
				EventCreateTime: current.CreateTime,
				Topic:           current.Topic,
				PartitionKey:    current.PartitionKey,
				Payload:         current.Payload,
				Headers:         current.Headers,
				AttemptCount:    current.AttemptCount,
				ErrorClass:      errorClass,
				FailedAt:        nowUTC,
			}
			inserted := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "service_owner"}, {Name: "event_id"}, {Name: "event_create_time"}},
				DoUpdates: clause.Assignments(map[string]any{
					"topic":         gorm.Expr("excluded.topic"),
					"partition_key": gorm.Expr("excluded.partition_key"),
					"payload":       gorm.Expr("excluded.payload"),
					"headers":       gorm.Expr("excluded.headers"),
					"attempt_count": gorm.Expr("excluded.attempt_count"),
					"error_class":   gorm.Expr("excluded.error_class"),
					"failed_at":     gorm.Expr("excluded.failed_at"),
					"replayed_at":   nil,
				}),
			}).Create(&dl)
			if inserted.Error != nil {
				return fmt.Errorf("write Outbox dead letter: %w", inserted.Error)
			}
			updated := tx.Model(&outboxRow{}).
				Where("id = ? AND create_time = ? AND claim_token = ?", event.ID, event.CreateTime.UTC(), event.ClaimToken).
				Updates(map[string]any{
					"dead_lettered_at": nowUTC,
					"last_error_class": errorClass,
					"claim_token":      nil,
					"lease_until":      nil,
					"update_time":      nowUTC,
				})
			if updated.Error != nil {
				return fmt.Errorf("dead-letter Outbox event: %w", updated.Error)
			}
			if updated.RowsAffected != 1 {
				return ErrLeaseLost
			}
			dead = true
			return nil
		}
		updated := tx.Model(&outboxRow{}).
			Where("id = ? AND create_time = ? AND claim_token = ?", event.ID, event.CreateTime.UTC(), event.ClaimToken).
			Updates(map[string]any{
				"next_attempt_at":  nextAttempt.UTC(),
				"last_error_class": errorClass,
				"claim_token":      nil,
				"lease_until":      nil,
				"update_time":      nowUTC,
			})
		if updated.Error != nil {
			return fmt.Errorf("schedule Outbox retry: %w", updated.Error)
		}
		if updated.RowsAffected != 1 {
			return ErrLeaseLost
		}
		return nil
	})
	if err != nil {
		return false, fmt.Errorf("record Outbox retry: %w", err)
	}
	return dead, nil
}

// ReplayDeadLetter requeues one failed event with an audited operator identity.
func (s *Store) ReplayDeadLetter(ctx context.Context, eventID uuid.UUID, createdAt time.Time, operatorID uuid.UUID, reason string, now time.Time) error {
	if eventID == uuid.Nil || operatorID == uuid.Nil || len(reason) == 0 || len(reason) > 500 {
		return fmt.Errorf("invalid Outbox replay request")
	}
	if err := s.requirePool(); err != nil {
		return err
	}
	nowUTC := now.UTC()
	createdUTC := createdAt.UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current struct{ ReplayedAt *time.Time }
		row := tx.Model(&outboxDeadLetterRow{}).
			Select("replayed_at").
			Where("event_id = ? AND event_create_time = ?", eventID, createdUTC).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&current)
		if row.Error != nil {
			return fmt.Errorf("read Outbox dead letter: %w", row.Error)
		}
		if row.RowsAffected != 1 || current.ReplayedAt != nil {
			return fmt.Errorf("outbox dead letter is unavailable for replay")
		}
		updated := tx.Model(&outboxRow{}).
			Where("id = ? AND create_time = ? AND dead_lettered_at IS NOT NULL AND published_at IS NULL", eventID, createdUTC).
			Updates(map[string]any{
				"dead_lettered_at": nil,
				"attempt_count":    0,
				"next_attempt_at":  nowUTC,
				"claim_token":      nil,
				"lease_until":      nil,
				"last_error_class": nil,
				"update_time":      nowUTC,
			})
		if updated.Error != nil {
			return fmt.Errorf("requeue Outbox event: %w", updated.Error)
		}
		if updated.RowsAffected != 1 {
			return ErrLeaseLost
		}
		updated = tx.Model(&outboxDeadLetterRow{}).
			Where("event_id = ? AND event_create_time = ? AND replayed_at IS NULL", eventID, createdUTC).
			Updates(map[string]any{"replayed_at": nowUTC})
		if updated.Error != nil {
			return fmt.Errorf("mark Outbox dead letter replayed: %w", updated.Error)
		}
		if updated.RowsAffected != 1 {
			return fmt.Errorf("outbox dead letter changed during replay")
		}
		inserted := tx.Create(&outboxDeadLetterAuditRow{
			ID:              uuid.New(),
			EventID:         eventID,
			EventCreateTime: createdUTC,
			OperatorID:      operatorID,
			Reason:          reason,
			CreatedAt:       nowUTC,
		})
		if inserted.Error != nil {
			return fmt.Errorf("audit Outbox dead letter replay: %w", inserted.Error)
		}
		if inserted.RowsAffected != 1 {
			return fmt.Errorf("audit Outbox dead letter replay: inserted %d rows", inserted.RowsAffected)
		}
		return nil
	})
}

func (s *Store) requirePool() error {
	if s == nil || s.db == nil || s.db.Statement == nil || s.db.Statement.ConnPool == nil {
		return ErrIndependentTransaction
	}
	if s.db.Error != nil {
		return s.db.Error
	}
	if _, inTransaction := s.db.Statement.ConnPool.(gorm.TxCommitter); inTransaction {
		return ErrIndependentTransaction
	}
	return nil
}

var _ application.Store = (*Store)(nil)
