// Package postgres persists Outbox events and partition metadata in PostgreSQL.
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

// ErrInvalidPruneBatchSize means a cleanup batch cannot make progress.
var ErrInvalidPruneBatchSize = errors.New("prune batch size must be positive")

const publishedEventRetention = 7 * 24 * time.Hour

type outboxPruneKey struct {
	ID         uuid.UUID `gorm:"column:id"`
	CreateTime time.Time `gorm:"column:create_time"`
}

// PartitionStore creates Outbox month partitions and moves overflow rows.
type PartitionStore struct {
	db *gorm.DB
}

// NewPartitionStore constructs a PostgreSQL partition maintainer.
func NewPartitionStore(db *gorm.DB) *PartitionStore {
	return &PartitionStore{db: db}
}

// EnsurePartitions makes the current UTC month and next three months writable.
// One transaction blocks Outbox writes while it moves default rows and attaches
// missing partitions; failures roll back both the move and the attachment.
func (s *PartitionStore) EnsurePartitions(ctx context.Context, now time.Time) error {
	current := now.UTC()
	first := time.Date(current.Year(), current.Month(), 1, 0, 0, 0, 0, time.UTC)
	if err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := lockOutboxExclusive(tx); err != nil {
			return fmt.Errorf("lock outbox for partition maintenance: %w", err)
		}
		for offset := range 4 {
			month := first.AddDate(0, offset, 0)
			if err := ensureMonth(tx, month); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return fmt.Errorf("ensure outbox partitions: %w", err)
	}
	return nil
}

// PrunePublished deletes one batch of events published more than seven days ago.
// Pending and locked events are skipped; run it periodically to revisit them.
func (s *PartitionStore) PrunePublished(ctx context.Context, now time.Time, batchSize int) (int64, error) {
	if batchSize <= 0 {
		return 0, ErrInvalidPruneBatchSize
	}
	var count int64
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		var keys []outboxPruneKey
		if err := tx.Table("infra.outbox").
			Select("id, create_time").
			Where("published_at < ?", now.UTC().Add(-publishedEventRetention)).
			Order("published_at, create_time, id").
			Limit(batchSize).
			Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"}).
			Find(&keys).Error; err != nil {
			return fmt.Errorf("prune published outbox events: %w", err)
		}
		if len(keys) == 0 {
			return nil
		}
		tuples := make([][]any, len(keys))
		for i, k := range keys {
			tuples[i] = []any{k.ID, k.CreateTime}
		}
		result := tx.Table("infra.outbox").
			Where("(id, create_time) IN ?", tuples).
			Delete(nil)
		if result.Error != nil {
			return fmt.Errorf("prune published outbox events: %w", result.Error)
		}
		count = result.RowsAffected
		return nil
	})
	return count, err
}

// DropEmptyPastPartitions removes completed UTC month partitions only after
// every row has been drained. The default and current month partitions remain.
func (s *PartitionStore) DropEmptyPastPartitions(ctx context.Context, now time.Time) (int, error) {
	current := now.UTC()
	first := time.Date(current.Year(), current.Month(), 1, 0, 0, 0, 0, time.UTC)
	dropped := 0
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := lockOutboxExclusive(tx); err != nil {
			return fmt.Errorf("lock outbox for partition cleanup: %w", err)
		}
		names, err := pastPartitionNames(tx, first)
		if err != nil {
			return err
		}
		for _, name := range names {
			// Catalog names are checked against the canonical YYYYMM format.
			table := "infra." + name
			var marker int
			res := tx.Table(table).Select("1").Limit(1).Scan(&marker)
			if res.Error != nil {
				return fmt.Errorf("check outbox partition %s: %w", name, res.Error)
			}
			if res.RowsAffected > 0 {
				continue
			}
			if err := detachAndDropOutboxPartition(tx, name, table); err != nil {
				return err
			}
			dropped++
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("drop empty outbox partitions: %w", err)
	}
	return dropped, nil
}

// lockOutboxExclusive acquires an ACCESS EXCLUSIVE table lock for partition DDL,
// which GORM query builders cannot express.
func lockOutboxExclusive(tx *gorm.DB) error {
	return tx.Exec("LOCK TABLE infra.outbox IN ACCESS EXCLUSIVE MODE").Error
}

// detachAndDropOutboxPartition executes PostgreSQL partition DETACH and DROP TABLE DDL,
// which GORM query builders cannot express.
func detachAndDropOutboxPartition(tx *gorm.DB, name, table string) error {
	if err := tx.Exec("ALTER TABLE infra.outbox DETACH PARTITION " + table).Error; err != nil {
		return fmt.Errorf("detach outbox partition %s: %w", name, err)
	}
	if err := tx.Exec("DROP TABLE " + table).Error; err != nil {
		return fmt.Errorf("drop outbox partition %s: %w", name, err)
	}
	return nil
}

func pastPartitionNames(tx *gorm.DB, currentMonth time.Time) ([]string, error) {
	var relnames []string
	if err := tx.Table("pg_inherits AS i").
		Joins("JOIN pg_class AS c ON c.oid = i.inhrelid").
		Joins("JOIN pg_namespace AS n ON n.oid = c.relnamespace").
		Where("i.inhparent = 'infra.outbox'::regclass AND n.nspname = ? AND c.relname ~ ?", "infra", "^outbox_[0-9]{6}$").
		Order("c.relname").
		Pluck("c.relname", &relnames).Error; err != nil {
		return nil, fmt.Errorf("list outbox partitions: %w", err)
	}
	var names []string
	for _, name := range relnames {
		month, err := time.Parse("200601", strings.TrimPrefix(name, "outbox_"))
		if err != nil || name != "outbox_"+month.Format("200601") {
			continue
		}
		if !month.AddDate(0, 1, 0).After(currentMonth) {
			names = append(names, name)
		}
	}
	return names, nil
}

func ensureMonth(tx *gorm.DB, month time.Time) error {
	name := "outbox_" + month.Format("200601")
	end := month.AddDate(0, 1, 0)
	var marker int
	res := tx.Table("pg_inherits AS i").
		Select("1").
		Joins("JOIN pg_class AS c ON c.oid = i.inhrelid").
		Joins("JOIN pg_namespace AS n ON n.oid = c.relnamespace").
		Where("i.inhparent = 'infra.outbox'::regclass AND n.nspname = ? AND c.relname = ?", "infra", name).
		Limit(1).
		Scan(&marker)
	if res.Error != nil {
		return fmt.Errorf("check outbox partition %s: %w", name, res.Error)
	}
	if res.RowsAffected > 0 {
		return nil
	}
	return createAndAttachOutboxPartition(tx, name, month, end)
}

// createAndAttachOutboxPartition executes PostgreSQL partition creation DDL,
// the atomic DELETE ... RETURNING -> INSERT overflow move CTE, and ATTACH PARTITION.
func createAndAttachOutboxPartition(tx *gorm.DB, name string, month, end time.Time) error {
	// name is derived solely from a UTC month, never from user-supplied SQL.
	if err := tx.Exec("CREATE TABLE infra." + name + " (LIKE infra.outbox INCLUDING ALL)").Error; err != nil {
		return fmt.Errorf("create outbox partition %s: %w", name, err)
	}
	move := `
		WITH moved AS (
			DELETE FROM infra.outbox_default
			WHERE create_time >= ? AND create_time < ?
			RETURNING id, topic, partition_key, payload, headers,
			          create_time, published_at, attempt_count, next_attempt_at,
			          claim_token, lease_until, last_error_class, dead_lettered_at,
			          update_time, is_delete
		)
		INSERT INTO infra.` + name + ` (
			id, topic, partition_key, payload, headers,
			create_time, published_at, attempt_count, next_attempt_at,
			claim_token, lease_until, last_error_class, dead_lettered_at,
			update_time, is_delete
		)
		SELECT id, topic, partition_key, payload, headers,
		       create_time, published_at, attempt_count, next_attempt_at,
		       claim_token, lease_until, last_error_class, dead_lettered_at,
		       update_time, is_delete FROM moved
	`
	if err := tx.Exec(move, month, end).Error; err != nil {
		return fmt.Errorf("move overflow events into %s: %w", name, err)
	}
	attach := fmt.Sprintf(
		"ALTER TABLE infra.outbox ATTACH PARTITION infra.%s FOR VALUES FROM ('%s') TO ('%s')",
		name, month.Format(time.RFC3339), end.Format(time.RFC3339),
	)
	if err := tx.Exec(attach).Error; err != nil {
		return fmt.Errorf("attach outbox partition %s: %w", name, err)
	}
	return nil
}
