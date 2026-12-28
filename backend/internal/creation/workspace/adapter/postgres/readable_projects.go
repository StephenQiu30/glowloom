package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
)

func readableProjectStates() []string {
	return []string{domain.ProjectStatusActive, domain.ProjectStatusArchived}
}

// ReadableProjectsForScope projects candidate project identities inside the caller
// snapshot. The caller must still authorize the projects it will expose.
func ReadableProjectsForScope(tx *gorm.DB, orgID, scopeID uuid.UUID) *gorm.DB {
	return projectsForScope(tx, scopeID).Select("id", "org_id").
		Where("org_id = ? AND status IN ?", orgID, readableProjectStates())
}

// HistoryProjectsForScope adds the originating surface only to the history projection.
func HistoryProjectsForScope(tx *gorm.DB, orgID, scopeID uuid.UUID) *gorm.DB {
	return ReadableProjectsForScope(tx, orgID, scopeID).Select("id", "org_id", "independent_media")
}

// ReadHistoryProjects checks only the projects in one page. The caller holds
// the live request's scope locks in the same transaction.
func ReadHistoryProjects(ctx context.Context, tx *gorm.DB, orgID, scopeID uuid.UUID, ids []uuid.UUID) ([]domain.Project, error) {
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return nil, workspacesource.ErrProjectDependencyUnavailable
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var rows []domain.Project
	err := ReadableProjectsForScope(tx.WithContext(ctx), orgID, scopeID).
		Select("id", "status", "independent_media", "independent_canvas", "revision").
		Where("id IN ?", ids).Order("id").Clauses(clause.Locking{Strength: "SHARE"}).Find(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if row.Revision < 1 {
			return nil, workspacesource.ErrProjectDependencyUnavailable
		}
	}
	return rows, nil
}

// LockReadableProjectForScope checks an already authorized history scope and
// holds the readable project until the caller's transaction ends.
func LockReadableProjectForScope(ctx context.Context, tx *gorm.DB, orgID, scopeID, projectID uuid.UUID) (bool, error) {
	return lockProjectForScope(ctx, ReadableProjectsForScope(tx, orgID, scopeID), projectID)
}

// LockActiveProjectForScope checks a live project in an already authorized
// creation scope and holds it through execution admission.
func LockActiveProjectForScope(ctx context.Context, tx *gorm.DB, scopeID, projectID uuid.UUID) (bool, error) {
	active := projectsForScope(tx, scopeID).Select("id").Where("status = ?", domain.ProjectStatusActive)
	return lockProjectForScope(ctx, active, projectID)
}

// ActiveProjectForScope checks whether an already authorized scope owns a live project.
func ActiveProjectForScope(ctx context.Context, tx *gorm.DB, scopeID, projectID uuid.UUID) (bool, error) {
	var count int64
	err := projectsForScope(tx.WithContext(ctx), scopeID).Where("id = ? AND status = ?", projectID, domain.ProjectStatusActive).
		Count(&count).Error
	return count == 1, err
}

func projectsForScope(tx *gorm.DB, scopeID uuid.UUID) *gorm.DB {
	return tx.Table("workspace.project").Where("owner_scope_id = ? AND NOT is_delete", scopeID)
}

// MainCanvasProjection supplies the primary canvas identity for an authorized
// project in a cross-module query. When requested, the surrounding transaction
// holds the project row through the dependent write.
func MainCanvasProjection(tx *gorm.DB, orgID, projectID uuid.UUID, lock bool) *gorm.DB {
	query := tx.Table("workspace.project").Select("id AS project_id, initial_canvas_id AS canvas_id").
		Where("id = ? AND org_id = ? AND NOT is_delete AND initial_canvas_id IS NOT NULL", projectID, orgID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	return query
}

func lockProjectForScope(ctx context.Context, query *gorm.DB, projectID uuid.UUID) (bool, error) {
	if _, ok := query.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	var row struct{ ID uuid.UUID }
	result := query.WithContext(ctx).Where("id = ?", projectID).Clauses(clause.Locking{Strength: "SHARE"}).Find(&row)
	return result.Error == nil && result.RowsAffected == 1, result.Error
}

// PublishedWorkProjects projects live project IDs for viewing an existing public
// work. The caller supplies the formal publication and Media visibility checks.
func PublishedWorkProjects(tx *gorm.DB) *gorm.DB {
	return tx.Table("workspace.project").Select("id").Where("NOT is_delete")
}

// ReadActiveProjectOrg resolves the project organization ahead of a separate
// worker authorization check in the caller's transaction.
func ReadActiveProjectOrg(ctx context.Context, tx *gorm.DB, id uuid.UUID) (uuid.UUID, error) {
	var org uuid.UUID
	err := tx.WithContext(ctx).Table("workspace.project").Select("org_id").
		Where("id = ? AND status = ? AND NOT is_delete", id, domain.ProjectStatusActive).Row().Scan(&org)
	return org, err
}
