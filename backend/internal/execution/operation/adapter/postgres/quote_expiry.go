package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ExpireQuoted advances only due quotes and batches whose live items all
// expired. The second transaction lets a later run recover a batch if a
// process stops after expiring its final item.
func (s *Store) ExpireQuoted(ctx context.Context, now time.Time, batchSize int) (application.ExpiredQuotes, error) {
	if s == nil || s.db == nil {
		return application.ExpiredQuotes{}, ErrUnavailable
	}
	if now.IsZero() || batchSize < 1 || batchSize > 1000 {
		return application.ExpiredQuotes{}, application.ErrInvalidQuoteExpiry
	}
	var counts application.ExpiredQuotes
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		expiredOps, err := expireDueOperationQuotesCTE(tx, now.UTC(), batchSize)
		if err != nil {
			return fmt.Errorf("expire due operation quotes: %w", err)
		}
		counts.Operations = expiredOps
		return nil
	})
	if err != nil {
		return counts, err
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []struct{ ID uuid.UUID }
		if err := tx.Table("operation.batch AS b").
			Select("b.id").
			Where("b.status = ? AND NOT b.is_delete", "quoted").
			Where("EXISTS (SELECT 1 FROM operation.operation AS o WHERE o.batch_id = b.id AND NOT o.is_delete)").
			Where("NOT EXISTS (SELECT 1 FROM operation.operation AS o WHERE o.batch_id = b.id AND o.status <> 'expired' AND NOT o.is_delete)").
			Order("b.create_time, b.id").
			Limit(batchSize).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "b"}, Options: "SKIP LOCKED"}).
			Scan(&rows).Error; err != nil {
			return fmt.Errorf("find fully expired batches: %w", err)
		}
		for _, row := range rows {
			updated := tx.Table("operation.batch AS b").
				Where("b.id = ? AND b.status = ? AND NOT b.is_delete", row.ID, "quoted").
				Where("NOT EXISTS (SELECT 1 FROM operation.operation AS o WHERE o.batch_id = b.id AND o.status <> 'expired' AND NOT o.is_delete)").
				Updates(map[string]any{
					"status":      "expired",
					"update_time": now.UTC(),
				})
			if updated.Error != nil {
				return fmt.Errorf("expire batch %s: %w", row.ID, updated.Error)
			}
			counts.Batches += updated.RowsAffected
		}
		return nil
	})
	if err != nil {
		return counts, err
	}
	return counts, nil
}

// expireDueOperationQuotesCTE uses a PostgreSQL data-modifying CTE (WITH ... UPDATE ... RETURNING)
// with FOR UPDATE SKIP LOCKED, which GORM query builders cannot express atomically.
func expireDueOperationQuotesCTE(tx *gorm.DB, now time.Time, batchSize int) (int64, error) {
	var result struct{ Operations int64 }
	err := tx.Raw(`
		WITH due AS (
		  SELECT id FROM operation.operation
		  WHERE status = 'quoted' AND quote_expires_at <= ? AND NOT is_delete
		  ORDER BY quote_expires_at, id LIMIT ? FOR UPDATE SKIP LOCKED
		), expired AS (
		  UPDATE operation.operation AS o
		  SET status = 'expired', failure_code = 'quote_expired', update_time = ?
		  FROM due WHERE o.id = due.id AND o.status = 'quoted'
		  RETURNING o.id
		)
		SELECT count(*) AS operations FROM expired
	`, now, batchSize, now).Scan(&result).Error
	return result.Operations, err
}
