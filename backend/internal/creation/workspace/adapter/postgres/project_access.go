package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// RequireOwnedProject rejects missing and other creators' project scopes alike.
func (s *Store) RequireOwnedProject(ctx context.Context, actor identityapp.Principal, id uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorizeProject(ctx, tx, actor, id, false); err != nil {
			return err
		}
		var exists int
		result := tx.Table("workspace.project").
			Select("1").
			Where("id = ? AND org_id = ? AND owner_scope_id = ?", id, actor.OrgID, actor.ScopeID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&exists)
		if result.Error != nil {
			return fmt.Errorf("check project owner: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrProjectNotFound
		}
		return nil
	})
}
