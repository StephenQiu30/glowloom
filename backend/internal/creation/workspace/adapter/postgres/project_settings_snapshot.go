package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
)

// ReadProjectAspectRatio reads an authorized project setting. When lock is set,
// the caller keeps its transaction open through any dependent write.
func ReadProjectAspectRatio(ctx context.Context, tx *gorm.DB, id uuid.UUID, lock bool) (string, error) {
	query := tx.WithContext(ctx).Table("workspace.project").Select("aspect_ratio").Where("id = ? AND NOT is_delete", id)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	var ratio string
	err := query.Row().Scan(&ratio)
	return ratio, err
}

// ReadProjectSettings reads the revision covered by a project content authorization.
// Use the same store and transaction that authorized access.
func (s *ProjectContentAccessStore) ReadProjectSettings(ctx context.Context, access application.ProjectContentAccess) (application.ProjectSettingsSnapshot, error) {
	var settings application.ProjectSettingsSnapshot
	if s == nil || s.tx == nil || s.tx.Statement == nil {
		return settings, source.ErrProjectDependencyUnavailable
	}
	if _, ok := s.tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return settings, source.ErrProjectDependencyUnavailable
	}
	if access.ProjectID == uuid.Nil || access.OrgID == uuid.Nil || access.OwnerScopeID == uuid.Nil || access.Revision < 1 {
		return settings, source.ErrProjectNotFound
	}
	q := s.tx.WithContext(ctx).Table("workspace.project").
		Select("id, revision, name, description, aspect_ratio, resolution, style_type, style_subtype, style_preset_id").
		Where("id = ? AND org_id = ? AND owner_scope_id = ? AND revision = ? AND NOT is_delete",
			access.ProjectID, access.OrgID, access.OwnerScopeID, access.Revision).
		Scan(&settings)
	if q.Error != nil {
		return application.ProjectSettingsSnapshot{}, fmt.Errorf("read project settings: %w", q.Error)
	}
	if q.RowsAffected != 1 {
		return application.ProjectSettingsSnapshot{}, source.ErrProjectNotFound
	}
	return settings, nil
}
