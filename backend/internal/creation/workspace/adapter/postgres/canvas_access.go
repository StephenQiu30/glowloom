package postgres

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectCanvasScope identifies the Workspace owner of a Canvas project.
type ProjectCanvasScope struct {
	OrgID            uuid.UUID
	OwnerScopeID     uuid.UUID
	ScopeKind        string
	ScopeOwner       *uuid.UUID
	IndependentMedia bool
	InitialCanvasID  *uuid.UUID
}

// ReadProjectCanvasScope resolves a live project's owning scope before authorization.
func ReadProjectCanvasScope(ctx context.Context, tx *gorm.DB, projectID uuid.UUID) (ProjectCanvasScope, error) {
	var facts ProjectCanvasScope
	err := tx.WithContext(ctx).Table("workspace.project AS p").
		Select("p.org_id, p.owner_scope_id, p.independent_media, p.initial_canvas_id, s.kind AS scope_kind, s.owner_user_id AS scope_owner").
		Joins("JOIN workspace.creation_scope s ON s.id = p.owner_scope_id").
		Where("p.id = ? AND NOT p.is_delete", projectID).Take(&facts).Error
	return facts, projectCanvasLookupError(err)
}

// TeamCanvasTarget is the Workspace identity used to issue a team invitation.
type TeamCanvasTarget struct {
	TeamID uuid.UUID
	OrgID  uuid.UUID
}

// ReadTeamCanvasTarget checks the Canvas binding against the current project and team.
func ReadTeamCanvasTarget(ctx context.Context, tx *gorm.DB, projectID, scopeID uuid.UUID) (TeamCanvasTarget, error) {
	var target TeamCanvasTarget
	err := tx.WithContext(ctx).Table("workspace.project AS p").
		Select("s.team_id, p.org_id").
		Joins("JOIN workspace.creation_scope s ON s.id = p.owner_scope_id AND s.kind = ?", "team").
		Where("p.id = ? AND p.owner_scope_id = ? AND NOT p.is_delete AND p.status IN ?", projectID, scopeID, readableProjectStates()).
		Take(&target).Error
	return target, projectCanvasLookupError(err)
}

// CanvasScopeEpochs are the current team and membership revisions used to fence Canvas writes.
type CanvasScopeEpochs struct {
	TeamID      *uuid.UUID
	ScopeEpoch  *int64
	MemberEpoch *int64
}

// ReadCanvasScopeEpochs reads the versions in one statement after acquiring the scope locks.
func ReadCanvasScopeEpochs(ctx context.Context, tx *gorm.DB, actorID, scopeID uuid.UUID) (CanvasScopeEpochs, error) {
	var epochs CanvasScopeEpochs
	err := tx.WithContext(ctx).Table("workspace.creation_scope AS s").
		Select("s.team_id, t.auth_epoch AS scope_epoch, m.auth_epoch AS member_epoch").
		Joins("LEFT JOIN workspace.team t ON t.id = s.team_id").
		Joins("LEFT JOIN workspace.team_member m ON m.team_id = s.team_id AND m.user_id = ?", actorID).
		Where("s.id = ?", scopeID).Take(&epochs).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return epochs, workspacesource.ErrScopeNotFound
	}
	return epochs, err
}

// CanvasProjectPresentation is the Workspace view of a project's main canvas.
type CanvasProjectPresentation struct {
	MainCanvasID uuid.UUID
	Name         string
	Archived     bool
	OwnerName    string
}

// CanvasProjectAccess binds the display and fencing fields to one admission.
type CanvasProjectAccess struct {
	application.ProjectContentAccess
	Presentation CanvasProjectPresentation
	Epochs       CanvasScopeEpochs
}

// AuthorizeCanvasInScope holds the scope, team and membership locks before
// reading their epochs. Lock the project once and project the same row into
// the socket response. The owner's display name never grants access.
func (s *ProjectContentAccessStore) AuthorizeCanvasInScope(ctx context.Context, actor identity.Principal, scopeID, projectID uuid.UUID, write bool, ownerNames *gorm.DB) (CanvasProjectAccess, error) {
	if !s.inTransaction() || s.scopes == nil || ownerNames == nil {
		return CanvasProjectAccess{}, workspacesource.ErrProjectDependencyUnavailable
	}
	scope, err := s.scopes.Resolve(ctx, actor, scopeID, write)
	if err != nil {
		return CanvasProjectAccess{}, err
	}
	if scope.ID != scopeID || scopeID == uuid.Nil || scope.PhysicalScopeID == uuid.Nil {
		return CanvasProjectAccess{}, workspacesource.ErrScopeNotFound
	}
	if projectID == uuid.Nil {
		return CanvasProjectAccess{}, workspacesource.ErrProjectNotFound
	}
	var row struct {
		Project contentProjectRow `gorm:"embedded"`
		CanvasScopeEpochs
		MainCanvasID    uuid.UUID
		Name, OwnerName string
	}
	lockStrength := "SHARE"
	if write {
		lockStrength = "UPDATE"
	}
	read := s.tx.WithContext(ctx).Table("workspace.project AS p").
		Select("p.id AS project_id, p.org_id, p.owner_scope_id, p.revision, p.status, p.initial_canvas_id AS main_canvas_id, p.name, owners.display_name AS owner_name, s.team_id, t.auth_epoch AS scope_epoch, m.auth_epoch AS member_epoch").
		Joins("JOIN workspace.creation_scope s ON s.id = p.owner_scope_id").
		Joins("LEFT JOIN workspace.team t ON t.id = s.team_id").
		Joins("LEFT JOIN workspace.team_member m ON m.team_id = s.team_id AND m.user_id = ?", actor.ID).
		Joins("LEFT JOIN (?) AS owners ON owners.id = p.owner_id", ownerNames).
		Where("p.id = ? AND p.org_id = ? AND NOT p.is_delete AND p.status IN ? AND p.owner_scope_id = ?",
			projectID, scope.PhysicalScopeID, readableProjectStates(), scope.ID).
		Clauses(clause.Locking{Strength: lockStrength, Table: clause.Table{Name: "p"}}).
		Scan(&row)
	facts, err := row.Project.validate(read, scope.PhysicalScopeID, projectID, write)
	if err != nil {
		return CanvasProjectAccess{}, err
	}
	if row.MainCanvasID == uuid.Nil {
		return CanvasProjectAccess{}, workspacesource.ErrProjectNotFound
	}
	return CanvasProjectAccess{
		ProjectContentAccess: facts,
		Presentation:         CanvasProjectPresentation{MainCanvasID: row.MainCanvasID, Name: row.Name, OwnerName: row.OwnerName, Archived: row.Project.Status == domain.ProjectStatusArchived},
		Epochs:               row.CanvasScopeEpochs,
	}, nil
}

// ReadCanvasProjectPresentation projects an authorized project and its optional
// owner name in a single snapshot. ownerNames supplies the Identity columns id and display_name.
func ReadCanvasProjectPresentation(ctx context.Context, tx, ownerNames *gorm.DB, projectID uuid.UUID) (CanvasProjectPresentation, error) {
	var row struct {
		MainCanvasID *uuid.UUID
		Name, Status string
		OwnerName    *string
	}
	err := tx.WithContext(ctx).Table("workspace.project AS p").
		Select("p.initial_canvas_id AS main_canvas_id, p.name, p.status, owners.display_name AS owner_name").
		Joins("LEFT JOIN (?) AS owners ON owners.id = p.owner_id", ownerNames).
		Where("p.id = ? AND NOT p.is_delete", projectID).Take(&row).Error
	if err != nil {
		return CanvasProjectPresentation{}, projectCanvasLookupError(err)
	}
	if row.MainCanvasID == nil || *row.MainCanvasID == uuid.Nil {
		return CanvasProjectPresentation{}, workspacesource.ErrProjectNotFound
	}
	facts := CanvasProjectPresentation{MainCanvasID: *row.MainCanvasID, Name: row.Name, Archived: row.Status == domain.ProjectStatusArchived}
	if row.OwnerName != nil {
		facts.OwnerName = *row.OwnerName
	}
	return facts, nil
}

func projectCanvasLookupError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return workspacesource.ErrProjectNotFound
	}
	return err
}
