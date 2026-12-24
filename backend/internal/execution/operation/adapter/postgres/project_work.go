package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// HasInflightWork reads only this module's persisted work for a project.
// The caller must authorize the project and hold its row lock in the injected
// transaction, which serializes this check with admission of new work.
func (s *Store) HasInflightWork(ctx context.Context, actor identityapp.Principal, projectID uuid.UUID) (bool, error) {
	if s == nil || s.db == nil {
		return false, ErrUnavailable
	}
	if projectID == uuid.Nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil {
		return false, identityapp.ErrForbidden
	}
	var found int
	res := s.db.WithContext(ctx).Table("operation.operation").
		Select("1").
		Where("project_id = ? AND status IN ? AND NOT is_delete", projectID, []string{
			"confirmed", "submitting", "submitted", "succeeded", "ingesting", "unknown", "reconciling", "manual", "cancelling",
		}).
		Limit(1).
		Scan(&found)
	if res.Error != nil {
		return false, fmt.Errorf("read operation project work: %w", res.Error)
	}
	return res.RowsAffected > 0, nil
}
