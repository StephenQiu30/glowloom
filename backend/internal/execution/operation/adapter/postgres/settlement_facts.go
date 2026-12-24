package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ReadSettlementFacts reads only financial metadata and lifecycle status for the internal finalizer.
// It grants no content access and allows existing liabilities to close after revocation.
func (s *Store) ReadSettlementFacts(ctx context.Context, id uuid.UUID) (application.SettlementFacts, error) {
	if s == nil {
		return application.SettlementFacts{}, ErrUnavailable
	}
	return s.ReadSettlementFactsInTransaction(ctx, s.db, id)
}

// ReadSettlementFactsInTransaction keeps financial metadata reads on the
// caller's connection, including when the Store was built from the root pool.
func (s *Store) ReadSettlementFactsInTransaction(ctx context.Context, tx *gorm.DB, id uuid.UUID) (application.SettlementFacts, error) {
	var result application.SettlementFacts
	if s == nil || s.db == nil || tx == nil {
		return result, ErrUnavailable
	}
	r := tx.WithContext(ctx).Table("operation.operation o").
		Select("o.status, o.project_id, o.capability, o.region, m.model_key, pr.unit AS price_unit").
		Joins("LEFT JOIN catalog.model_profile_version v ON v.id = o.model_profile_version_id").
		Joins("LEFT JOIN catalog.model_profile m ON m.id = v.model_profile_id").
		Joins("LEFT JOIN catalog.price_rule_version pr ON pr.id = o.price_rule_version_id").
		Where("o.id = ? AND NOT o.is_delete", id).
		Scan(&result)
	if r.Error != nil {
		return result, fmt.Errorf("read settlement facts: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return result, ErrNotFound
	}
	var owner string
	if err := tx.WithContext(ctx).Table("(SELECT 1) AS _").Select("infra.runtime_owner()").Scan(&owner).Error; err != nil {
		return result, err
	}
	return result, nil
}
