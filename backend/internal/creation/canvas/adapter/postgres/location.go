package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// HasProjectDocument reports whether a live document belongs to the project.
func HasProjectDocument(tx *gorm.DB, project, id uuid.UUID) (bool, error) {
	var exists bool
	err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.document WHERE id=? AND project_id=? AND NOT is_delete)`, id, project).Row().Scan(&exists)
	return exists, err
}

// Locate reads an ownership candidate, then validates its live request authority.
func (s *Store) Locate(ctx context.Context, actor identity.Principal, id uuid.UUID) (application.Location, error) {
	var result application.Location
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var candidate struct{ ProjectID, OrgID, ScopeID uuid.UUID }
		r := tx.Raw(`SELECT p.id AS project_id,p.org_id,p.owner_scope_id AS scope_id FROM canvas.document d JOIN workspace.project p ON p.id=d.project_id WHERE d.id=? AND NOT d.is_delete AND NOT p.is_delete AND p.status IN ('active','archived')`, id).Scan(&candidate)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 || candidate.ScopeID == uuid.Nil {
			return application.ErrNotFound
		}
		// Preserve the authenticated session. Only server-owned routing fields change.
		actor.ScopeID = candidate.ScopeID
		actor.OrgID = candidate.OrgID
		if err := s.authorize(tx, actor, candidate.ProjectID, false); err != nil {
			return err
		}
		exists, err := HasProjectDocument(tx, candidate.ProjectID, id)
		if err != nil {
			return err
		}
		if !exists {
			return application.ErrNotFound
		}
		result = application.Location{CanvasID: id, ProjectID: candidate.ProjectID, ScopeID: candidate.ScopeID}
		return nil
	})
	return result, err
}

// TeamInvitationCandidate resolves routing only. The caller must subsequently authorize the reader.
func TeamInvitationCandidate(tx *gorm.DB, id uuid.UUID) (identity.CanvasInvitationTarget, uuid.UUID, error) {
	var row struct{ ProjectID, ScopeID, TeamID, OrgID uuid.UUID }
	r := tx.Raw(`SELECT p.id AS project_id,p.owner_scope_id AS scope_id,p.org_id,s.team_id
		FROM canvas.document d JOIN workspace.project p ON p.id=d.project_id
		JOIN workspace.creation_scope s ON s.id=p.owner_scope_id AND s.kind='team'
		WHERE d.id=? AND NOT d.is_delete AND NOT p.is_delete AND p.status IN ('active','archived')`, id).Scan(&row)
	if r.Error != nil {
		return identity.CanvasInvitationTarget{}, uuid.Nil, r.Error
	}
	if r.RowsAffected != 1 || row.TeamID == uuid.Nil {
		return identity.CanvasInvitationTarget{}, uuid.Nil, identity.ErrCanvasInvitationTarget
	}
	return identity.CanvasInvitationTarget{TeamID: row.TeamID, CanvasInvitationDestination: identity.CanvasInvitationDestination{
		CanvasID: id, ProjectID: row.ProjectID, ScopeID: row.ScopeID,
	}}, row.OrgID, nil
}

// LockTeamInvitationCanvas retains the live document binding until the invite transaction ends.
// The caller must already hold the project authorization lock.
func LockTeamInvitationCanvas(tx *gorm.DB, target identity.CanvasInvitationTarget) error {
	var row struct{ ID uuid.UUID }
	r := tx.Raw(`SELECT id FROM canvas.document WHERE id=? AND project_id=? AND NOT is_delete FOR SHARE`, target.CanvasID, target.ProjectID).Scan(&row)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return identity.ErrCanvasInvitationTarget
	}
	return nil
}
