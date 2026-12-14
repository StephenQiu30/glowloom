package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// IndependentProjectOrganization resolves a live personal project owned by the actor.
func IndependentProjectOrganization(ctx context.Context, tx *gorm.DB, actorID, scopeID, projectID uuid.UUID) (uuid.UUID, error) {
	var orgID uuid.UUID
	err := tx.WithContext(ctx).Table("workspace.project AS p").Select("p.org_id").
		Joins("JOIN workspace.creation_scope s ON s.id = p.owner_scope_id").
		Where("p.id = ? AND s.id = ? AND s.kind = 'personal' AND s.owner_user_id = ?", projectID, scopeID, actorID).
		Where("p.independent_media AND p.status = ? AND NOT p.is_delete", domain.ProjectStatusActive).
		Row().Scan(&orgID)
	return orgID, err
}

// EnsureIndependentCreation resolves a hidden, stable media container after
// rechecking the active creation scope in the same transaction.
func (s *Store) EnsureIndependentCreation(ctx context.Context, actor identity.Principal) (domain.Project, error) {
	if s == nil || s.db == nil {
		return domain.Project{}, ErrUnavailable
	}
	var project domain.Project
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, actor, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", "independent-creation/"+actor.ScopeID.String()).Error; err != nil {
			return fmt.Errorf("lock independent creation: %w", err)
		}
		var row struct{ ID uuid.UUID }
		read := tx.Raw(`SELECT id FROM workspace.project
            WHERE owner_scope_id=? AND org_id=? AND independent_media AND status='active' AND NOT is_delete`, actor.ScopeID, actor.OrgID).Scan(&row)
		if read.Error != nil {
			return fmt.Errorf("read independent creation: %w", read.Error)
		}
		if read.RowsAffected == 0 {
			if err := s.requireScope(ctx, tx, actor, true); err != nil {
				return err
			}
			row.ID = uuid.New()
			defaults := domain.Project{
				ID: row.ID, OrgID: actor.OrgID, OwnerID: actor.ID,
				IndependentMedia: true, Name: "独立创作",
				AspectRatio: "16:9", StyleType: "realistic",
				Resolution: "1080p", Status: domain.ProjectStatusActive, Revision: 1,
			}
			if err := createProjectRowsInTx(tx, defaults, actor.ScopeID); err != nil {
				return err
			}
		}
		var err error
		project, err = readProjectInTx(tx, actor.OrgID, row.ID)
		return err
	})
	return project, err
}

// BindPersonalContainer publishes the registered primary for a hidden media container.
// The scope advisory lock is held by EnsureIndependentCreation in this transaction.
func BindPersonalContainer(tx *gorm.DB, actor identity.Principal, project, main uuid.UUID) error {
	r := tx.Exec(`UPDATE workspace.project SET initial_canvas_id=? WHERE id=? AND owner_id=? AND owner_scope_id=? AND org_id=? AND independent_media AND NOT is_delete AND status='active' AND initial_canvas_id IS NULL`, main, project, actor.ID, actor.ScopeID, actor.OrgID)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return ErrProjectNotFound
	}
	return nil
}
