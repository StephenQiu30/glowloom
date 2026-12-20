package canvas

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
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
			row, err := workspacepg.ReadProjectCanvasScope(ctx, tx, project)
			if err != nil {
				return socketScopeError(err)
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
			account, err := identitypg.NewStore(tx).ReadActiveAccountEpochs(ctx, actor.ID)
			if err != nil {
				return err
			}
			admission.Actor = actor
			admission.Versions = []app.AuthorityVersion{
				{Kind: "account", Subject: actor.ID, Revision: account.SessionEpoch},
				{Kind: "platform_account", Subject: actor.ID, Revision: account.PlatformEpoch},
				{Kind: "project", Subject: project, Revision: facts.Revision},
				{Kind: "agent_run", Subject: grant.RootRunID, Revision: grant.AuthorizationRevision},
				{Kind: "agent_owner", Subject: grant.RootRunID, Revision: grant.OwnerEpoch},
			}
			team, err := projectScopeVersions(ctx, tx, actor.ID, actor.ScopeID)
			if err != nil {
				return err
			}
			admission.Versions, err = app.OrderedAuthorityVersions(append(admission.Versions, team...))
			if err != nil {
				return err
			}
			return readProjectPresentation(ctx, tx, project, &admission.Presentation)
		})
		return admission, err
	}
}

func projectScopeVersions(ctx context.Context, tx *gorm.DB, actor, scope uuid.UUID) ([]app.AuthorityVersion, error) {
	epochs, err := workspacepg.ReadCanvasScopeEpochs(ctx, tx, actor, scope)
	if errors.Is(err, workspacesource.ErrScopeNotFound) {
		return nil, identity.ErrForbidden
	}
	if err != nil {
		return nil, err
	}
	return canvasScopeVersions(actor, scope, epochs)
}

func canvasScopeVersions(actor, scope uuid.UUID, epochs workspacepg.CanvasScopeEpochs) ([]app.AuthorityVersion, error) {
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
