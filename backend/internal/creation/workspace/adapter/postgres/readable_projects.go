package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
)

func readableProjectStates() []string {
	return []string{domain.ProjectStatusActive, domain.ProjectStatusArchived}
}

// ReadableProjectsForScope projects candidate project identities inside the caller
// snapshot. The caller must still authorize the projects it will expose.
func ReadableProjectsForScope(tx *gorm.DB, orgID, scopeID uuid.UUID) *gorm.DB {
	return tx.Table("workspace.project").Select("id", "org_id").
		Where("org_id = ? AND owner_scope_id = ? AND NOT is_delete AND status IN ?", orgID, scopeID, readableProjectStates())
}
