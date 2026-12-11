package canvas

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// GrantProjectAuthority rechecks the actor and project bound to a Canvas grant.
type GrantProjectAuthority func(context.Context, agent.Grant, uuid.UUID) (app.AccessAdmission, error)

// WorkspaceGrantProjectAuthority authorizes only the admitted target. A
// cross-scope target must be the actor's own independent personal canvas.
func WorkspaceGrantProjectAuthority(db *gorm.DB) GrantProjectAuthority {
	return func(ctx context.Context, grant agent.Grant, project uuid.UUID) (app.AccessAdmission, error) {
		if grant.Scope.CanvasID == nil || project == uuid.Nil {
			return app.AccessAdmission{}, agent.ErrGrant
		}
		admission := app.AccessAdmission{DocumentID: *grant.Scope.CanvasID, ProjectID: project, ExpiresAt: grant.ExpiresAt}
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			var row struct {
				OrgID            uuid.UUID
				OwnerScopeID     uuid.UUID
				ScopeKind        string
				ScopeOwner       *uuid.UUID
				IndependentMedia bool
			}
			found := tx.Raw(`SELECT p.org_id,p.owner_scope_id,p.independent_media,s.kind AS scope_kind,s.owner_user_id AS scope_owner
FROM workspace.project p JOIN workspace.creation_scope s ON s.id=p.owner_scope_id WHERE p.id=? AND NOT p.is_delete`, project).Scan(&row)
			if found.Error != nil {
				return found.Error
			}
			if found.RowsAffected != 1 {
				return app.ErrNotFound
			}
			if grant.Scope.ProjectID != project || grant.Scope.ScopeID != row.OwnerScopeID || grant.Scope.OrgID != row.OrgID {
				if row.ScopeKind != "personal" || row.ScopeOwner == nil || *row.ScopeOwner != grant.Scope.ActorID || !row.IndependentMedia {
					return agent.ErrGrant
				}
			}
			actor := identity.Principal{ID: grant.Scope.ActorID, OrgID: row.OrgID, ScopeID: row.OwnerScopeID}
			projectAccess := scopewire.ProvideWorkerProjectContentAccess(tx)
			facts, err := projectAccess.Authorize(ctx, actor, project, true)
			admission.Writable = err == nil
			if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacedomain.ErrProjectStateConflict) || errors.Is(err, identity.ErrForbidden) {
				facts, err = projectAccess.Authorize(ctx, actor, project, false)
			}
			if err != nil {
				return socketScopeError(err)
			}
			var account struct{ SessionEpoch, PlatformEpoch int64 }
			found = tx.Raw(`SELECT session_epoch,platform_epoch FROM identity."user" WHERE id=? AND status='active' AND NOT is_delete`, actor.ID).Scan(&account)
			if found.Error != nil {
				return found.Error
			}
			if found.RowsAffected != 1 {
				return identity.ErrForbidden
			}
			admission.Actor = actor
			admission.Versions = []app.AuthorityVersion{
				{Kind: "account", Subject: actor.ID, Revision: account.SessionEpoch},
				{Kind: "platform_account", Subject: actor.ID, Revision: account.PlatformEpoch},
				{Kind: "project", Subject: project, Revision: facts.Revision},
				{Kind: "agent_run", Subject: grant.RootRunID, Revision: grant.AuthorizationRevision},
				{Kind: "agent_owner", Subject: grant.RootRunID, Revision: grant.OwnerEpoch},
			}
			team, err := projectScopeVersions(tx, actor.ID, actor.ScopeID)
			if err != nil {
				return err
			}
			admission.Versions, err = app.OrderedAuthorityVersions(append(admission.Versions, team...))
			if err != nil {
				return err
			}
			return readProjectPresentation(tx, project, &admission.Presentation)
		})
		return admission, err
	}
}

func projectScopeVersions(tx *gorm.DB, actor, scope uuid.UUID) ([]app.AuthorityVersion, error) {
	var epochs struct {
		TeamID                  *uuid.UUID
		ScopeEpoch, MemberEpoch *int64
	}
	q := tx.Raw(`SELECT s.team_id,t.auth_epoch AS scope_epoch,m.auth_epoch AS member_epoch
FROM workspace.creation_scope s LEFT JOIN workspace.team t ON t.id=s.team_id
LEFT JOIN workspace.team_member m ON m.team_id=s.team_id AND m.user_id=?
WHERE s.id=?`, actor, scope).Scan(&epochs)
	if q.Error != nil {
		return nil, q.Error
	}
	if q.RowsAffected != 1 {
		return nil, identity.ErrForbidden
	}
	if epochs.TeamID == nil {
		return nil, nil
	}
	if epochs.ScopeEpoch == nil || epochs.MemberEpoch == nil {
		return nil, identity.ErrForbidden
	}
	return []app.AuthorityVersion{
		{Kind: "scope", Subject: scope, Revision: *epochs.ScopeEpoch},
		{Kind: "membership", Subject: app.MembershipAuthoritySubject(scope, actor), Revision: *epochs.MemberEpoch},
	}, nil
}
