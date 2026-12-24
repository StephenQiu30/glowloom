// Package postgres records Kafka consumer effects and event IDs in one transaction.
package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type processedEventRecord struct {
	ID       uuid.UUID `gorm:"column:id;type:uuid"`
	Consumer string    `gorm:"column:consumer"`
	EventID  uuid.UUID `gorm:"column:event_id;type:uuid"`
}

func (processedEventRecord) TableName() string { return "infra.processed_event" }

var (
	// ErrConsumerRequired means the consumer name is empty.
	ErrConsumerRequired = errors.New("consumer name is required")
	// ErrInvalidEventID means the event ID is not a UUID.
	ErrInvalidEventID = errors.New("invalid event ID")
	// ErrHandlerRequired means there is no effect to execute.
	ErrHandlerRequired = errors.New("event handler is required")
	// ErrInvalidPruneBatchSize means a cleanup batch cannot make progress.
	ErrInvalidPruneBatchSize = errors.New("prune batch size must be positive")
)

const processedEventRetention = 30 * 24 * time.Hour

// Store owns the PostgreSQL transaction for one consumer event.
type Store struct {
	db *gorm.DB
}

// NewStore constructs an event deduplication store.
func NewStore(db *gorm.DB) *Store {
	return &Store{db: db}
}

// ProcessOnce records an event and runs its effect in the same transaction.
// The handler must use tx for PostgreSQL writes. External effects may repeat if
// they succeed but the database commit fails; they must accept the event ID as
// an idempotency key or tolerate at-least-once execution.
func (s *Store) ProcessOnce(ctx context.Context, consumer, eventID string, handle func(context.Context, *gorm.DB) error) (bool, error) {
	consumer = strings.TrimSpace(consumer)
	if consumer == "" {
		return false, ErrConsumerRequired
	}
	id, err := uuid.Parse(eventID)
	if err != nil {
		return false, fmt.Errorf("%w: %w", ErrInvalidEventID, err)
	}
	if handle == nil {
		return false, ErrHandlerRequired
	}
	markerID, err := uuid.NewV7()
	if err != nil {
		return false, fmt.Errorf("create processed event ID: %w", err)
	}
	applied := false
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		inserted := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "service_owner"}, {Name: "consumer"}, {Name: "event_id"}},
			DoNothing: true,
		}).Create(&processedEventRecord{
			ID:       markerID,
			Consumer: consumer,
			EventID:  id,
		})
		if inserted.Error != nil {
			return fmt.Errorf("claim event for consumer %s: %w", consumer, inserted.Error)
		}
		if inserted.RowsAffected == 0 {
			return nil
		}
		if inserted.RowsAffected != 1 {
			return fmt.Errorf("claim event for consumer %s: inserted %d rows", consumer, inserted.RowsAffected)
		}
		if err := handle(ctx, tx); err != nil {
			return fmt.Errorf("handle event for consumer %s: %w", consumer, err)
		}
		applied = true
		return nil
	})
	if err != nil {
		return false, fmt.Errorf("process event %s: %w", id, err)
	}
	return applied, nil
}

// ProcessExternalOnce records an event only after an external effect succeeds.
// The effect can run twice when PostgreSQL commit fails after it succeeds.
func (s *Store) ProcessExternalOnce(ctx context.Context, consumer, eventID string, handle func(context.Context) error) (bool, error) {
	if handle == nil {
		return false, ErrHandlerRequired
	}
	return s.ProcessOnce(ctx, consumer, eventID, func(ctx context.Context, _ *gorm.DB) error {
		return handle(ctx)
	})
}

// PruneExpired deletes one batch of consumer markers older than 30 days.
// Call repeatedly until it returns zero; rows still being processed are skipped.
func (s *Store) PruneExpired(ctx context.Context, now time.Time, batchSize int) (int64, error) {
	if batchSize <= 0 {
		return 0, ErrInvalidPruneBatchSize
	}
	var count int64
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var ids []uuid.UUID
		if err := tx.Model(&processedEventRecord{}).
			Where("create_time < ?", now.UTC().Add(-processedEventRetention)).
			Order("create_time, id").
			Limit(batchSize).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Pluck("id", &ids).Error; err != nil {
			return fmt.Errorf("prune expired processed events: %w", err)
		}
		if len(ids) == 0 {
			return nil
		}
		result := tx.Where("id IN ?", ids).Delete(&processedEventRecord{})
		if result.Error != nil {
			return fmt.Errorf("prune expired processed events: %w", result.Error)
		}
		count = result.RowsAffected
		return nil
	})
	return count, err
}
