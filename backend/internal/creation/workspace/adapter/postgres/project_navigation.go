package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ReadProjectNavigation uses the caller's authorized transaction and never guesses a replacement main document.
func (s *Store) ReadProjectNavigation(ctx context.Context, actor identity.Principal, id uuid.UUID) (application.ProjectNavigation, error) {
	var result application.ProjectNavigation
	if s == nil || s.db == nil {
		return result, ErrUnavailable
	}
	if err := s.requireScope(ctx, s.db, actor, false); err != nil {
		return result, err
	}
	read := s.db.WithContext(ctx).Table("workspace.project AS p").
		Select("p.initial_canvas_id AS main_canvas_id, p.name, COALESCE(u.display_name, '') AS owner_name, p.status = ? AS archived", domain.ProjectStatusArchived).
		Joins(`LEFT JOIN identity."user" u ON u.id = p.owner_id AND NOT u.is_delete`).
		Where("p.id = ? AND p.org_id = ? AND p.owner_scope_id = ? AND NOT p.is_delete", id, actor.OrgID, actor.ScopeID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}}).
		Scan(&result)
	if read.Error != nil {
		return result, fmt.Errorf("read project navigation: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return result, workspacesource.ErrProjectNotFound
	}
	return result, nil
}
