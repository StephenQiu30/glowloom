package postgres

import (
	"context"
	"fmt"
	"time"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// PartitionStore manages monthly partitions for immutable wallet entries.
type PartitionStore struct{ db *gorm.DB }

// NewPartitionStore constructs a wallet entry partition maintainer.
func NewPartitionStore(db *gorm.DB) *PartitionStore { return &PartitionStore{db: db} }

// EnsurePartitions creates the current and next three UTC wallet-entry months.
// The default partition remains writable while missing month data is moved.
func (s *PartitionStore) EnsurePartitions(ctx context.Context, now time.Time) error {
	current := now.UTC()
	first := time.Date(current.Year(), current.Month(), 1, 0, 0, 0, 0, time.UTC)
	if err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := lockWalletEntryTableExclusive(tx); err != nil {
			return fmt.Errorf("lock wallet entries for partition maintenance: %w", err)
		}
		for offset := range 4 {
			if err := ensureWalletEntryMonth(tx, first.AddDate(0, offset, 0)); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return fmt.Errorf("ensure wallet entry partitions: %w", err)
	}
	return nil
}

func ensureWalletEntryMonth(tx *gorm.DB, month time.Time) error {
	name := "wallet_entry_" + month.Format("200601")
	end := month.AddDate(0, 1, 0)
	var present int
	read := tx.Table("pg_inherits AS i").
		Select("1").
		Joins("JOIN pg_class AS c ON c.oid = i.inhrelid").
		Joins("JOIN pg_namespace AS n ON n.oid = c.relnamespace").
		Where("i.inhparent = 'billing.wallet_entry'::regclass AND n.nspname = ? AND c.relname = ?", "billing", name).
		Limit(1).
		Scan(&present)
	if read.Error != nil {
		return fmt.Errorf("check wallet entry partition %s: %w", name, read.Error)
	}
	if read.RowsAffected > 0 {
		return nil
	}
	if err := createWalletEntryPartitionTable(tx, name); err != nil {
		return fmt.Errorf("create wallet entry partition %s: %w", name, err)
	}
	if err := moveWalletEntriesToPartition(tx, name, month, end); err != nil {
		return fmt.Errorf("move wallet entries into %s: %w", name, err)
	}
	if err := attachWalletEntryPartition(tx, name, month, end); err != nil {
		return fmt.Errorf("attach wallet entry partition %s: %w", name, err)
	}
	return nil
}

// lockWalletEntryTableExclusive executes PostgreSQL table-level LOCK TABLE DDL not expressible in GORM.
func lockWalletEntryTableExclusive(tx *gorm.DB) error {
	return tx.Exec("LOCK TABLE billing.wallet_entry IN ACCESS EXCLUSIVE MODE").Error
}

// createWalletEntryPartitionTable executes PostgreSQL CREATE TABLE ... LIKE DDL not expressible in GORM.
func createWalletEntryPartitionTable(tx *gorm.DB, name string) error {
	return tx.Exec("CREATE TABLE billing." + name + " (LIKE billing.wallet_entry INCLUDING ALL)").Error
}

// moveWalletEntriesToPartition runs a PostgreSQL data-modifying CTE (DELETE ... RETURNING INTO INSERT) not expressible in GORM.
func moveWalletEntriesToPartition(tx *gorm.DB, name string, start, end time.Time) error {
	move := `WITH moved AS (
		DELETE FROM billing.wallet_entry_default WHERE created_at >= ? AND created_at < ?
		RETURNING id,scope_id,lot_id,reservation_id,command_id,hold_id,kind,amount_micros,
			available_delta_micros,held_delta_micros,redeemed_delta_micros,expired_delta_micros,funding_delta_micros,created_at
	) INSERT INTO billing.` + name + ` (id,scope_id,lot_id,reservation_id,command_id,hold_id,kind,amount_micros,
		available_delta_micros,held_delta_micros,redeemed_delta_micros,expired_delta_micros,funding_delta_micros,created_at)
	SELECT id,scope_id,lot_id,reservation_id,command_id,hold_id,kind,amount_micros,
		available_delta_micros,held_delta_micros,redeemed_delta_micros,expired_delta_micros,funding_delta_micros,created_at FROM moved`
	return tx.Exec(move, start, end).Error
}

// attachWalletEntryPartition executes PostgreSQL ALTER TABLE ... ATTACH PARTITION DDL not expressible in GORM.
func attachWalletEntryPartition(tx *gorm.DB, name string, start, end time.Time) error {
	attach := fmt.Sprintf("ALTER TABLE billing.wallet_entry ATTACH PARTITION billing.%s FOR VALUES FROM ('%s') TO ('%s')", name, start.Format(time.RFC3339), end.Format(time.RFC3339))
	return tx.Exec(attach).Error
}
