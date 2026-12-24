package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm/clause"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CreateCopyTargetBudget creates an independent zero budget for one unpublished target.
// The coordinator injects its transaction; source financial facts are never queried.
func (s *Store) CreateCopyTargetBudget(ctx context.Context, actor identityapp.Principal, target uuid.UUID) error {
	if s == nil || s.db == nil || target == uuid.Nil {
		return ErrUnavailable
	}
	tx := s.db.WithContext(ctx)
	if err := s.requireProject(tx, actor, target, true); err != nil {
		return err
	}
	var present int
	read := tx.Table("workspace.project").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Select("1").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", target, actor.OrgID, "copying").
		Scan(&present)
	if read.Error != nil {
		return fmt.Errorf("authorize copied project budget: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return ErrNotFound
	}
	copyBudget := budgetRecord{
		ID:             uuid.New(),
		ProjectID:      target,
		LimitMicros:    0,
		ReservedMicros: 0,
		SettledMicros:  0,
		IsOverrun:      false,
		Revision:       1,
	}
	if err := tx.Select("id", "project_id", "limit_micros", "reserved_micros", "settled_micros", "is_overrun", "revision").
		Create(&copyBudget).Error; err != nil {
		return fmt.Errorf("create independent copy budget: %w", err)
	}
	return nil
}

// VerifyCopyTargetBudget proves the unpublished copy still has its independent zero budget.
func (s *Store) VerifyCopyTargetBudget(ctx context.Context, actor identityapp.Principal, target uuid.UUID) error {
	if s == nil || s.db == nil || target == uuid.Nil {
		return ErrUnavailable
	}
	if err := s.requireProject(s.db.WithContext(ctx), actor, target, true); err != nil {
		return err
	}
	var present int
	read := s.db.WithContext(ctx).
		Table("billing.budget AS b").
		Select("1").
		Joins("JOIN workspace.project AS p ON p.id = b.project_id").
		Where("p.id = ? AND p.org_id = ? AND p.status = ? AND NOT p.is_delete AND NOT b.is_delete AND b.limit_micros = 0 AND b.reserved_micros = 0 AND b.settled_micros = 0 AND NOT b.is_overrun",
			target, actor.OrgID, "copying").
		Limit(1).
		Scan(&present)
	if read.Error != nil {
		return read.Error
	}
	if read.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}
