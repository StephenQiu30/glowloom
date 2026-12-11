// Package canvas wires live canvas authorization.
package canvas

import (
	"context"
	"errors"
	"net/http"
	"time"

	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"

	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"

	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"

	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// SocketAuthority authenticates a canvas socket and resolves its creation scope.
func SocketAuthority(db *gorm.DB, auth *identityhttp.EmailAuthHandler) canvaslive.Authorize {
	return func(ctx context.Context, r *http.Request, document, scope uuid.UUID, csrf string) (identity.Principal, bool, error) {
		actor, err := auth.AuthenticateSocket(ctx, r, csrf)
		if err != nil {
			return actor, false, err
		}
		writable := false
		err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			selected, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, scope, false)
			if err != nil {
				return socketScopeError(err)
			}
			actor.ScopeID, actor.OrgID = selected.ID, selected.PhysicalScopeID
			project, err := canvaspg.NewStore(tx, nil).DocumentProject(ctx, document)
			if err != nil {
				return err
			}
			_, writable, err = authorizeSocketProject(ctx, tx, actor, project)
			return err
		})
		return actor, writable, err
	}
}

// ProjectSocketAuthority verifies a live session and project membership for Canvas sockets.
type ProjectSocketAuthority func(context.Context, *http.Request, uuid.UUID, uuid.UUID, uuid.UUID, string) (canvasapp.AccessAdmission, error)

// WorkspaceProjectSocketAuthority consumes a document binding looked up by the
// trusted Canvas service. Backend authorizes the project without querying its graph.
func WorkspaceProjectSocketAuthority(db *gorm.DB, auth *identityhttp.EmailAuthHandler) ProjectSocketAuthority {
	return func(ctx context.Context, r *http.Request, document, project, scope uuid.UUID, csrf string) (canvasapp.AccessAdmission, error) {
		actor, expiry, err := auth.AuthenticateSocketAccess(ctx, r, csrf)
		if err != nil {
			return canvasapp.AccessAdmission{}, err
		}
		if expiry.IsZero() {
			return canvasapp.AccessAdmission{}, identity.ErrSessionInvalid
		}
		admission := canvasapp.AccessAdmission{ProjectID: project, DocumentID: document, ExpiresAt: expiry}
		err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			selected, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, scope, false)
			if err != nil {
				return socketScopeError(err)
			}
			actor.ScopeID, actor.OrgID = selected.ID, selected.PhysicalScopeID
			facts, writable, err := authorizeSocketProject(ctx, tx, actor, project)
			if err != nil {
				return err
			}
			admission.Actor, admission.Writable = actor, writable
			if err := readProjectPresentation(ctx, tx, project, &admission.Presentation); err != nil {
				return err
			}
			admission.Versions = []canvasapp.AuthorityVersion{
				{Kind: "account", Subject: actor.ID, Revision: actor.CredentialEpoch},
				{Kind: "platform_account", Subject: actor.ID, Revision: actor.PlatformEpoch},
				{Kind: "session", Subject: actor.SessionID, Revision: 1},
				{Kind: "project", Subject: project, Revision: facts.Revision},
			}
			team, err := projectScopeVersions(ctx, tx, actor.ID, scope)
			if err != nil {
				return err
			}
			admission.Versions, err = canvasapp.OrderedAuthorityVersions(append(admission.Versions, team...))
			return err
		})
		if err == nil && !admission.ExpiresAt.After(time.Now()) {
			err = identity.ErrAccessExpired
		}
		return admission, err
	}
}

func authorizeSocketProject(ctx context.Context, tx *gorm.DB, actor identity.Principal, project uuid.UUID) (workspaceapp.ProjectContentAccess, bool, error) {
	reader := scopewire.ProvideProjectContentAccess(tx)
	facts, err := reader.Authorize(ctx, actor, project, true)
	if err == nil {
		return facts, true, nil
	}
	if !errors.Is(err, workspacesource.ErrScopeNotFound) && !errors.Is(err, workspacedomain.ErrProjectStateConflict) && !errors.Is(err, identity.ErrForbidden) {
		return facts, false, socketScopeError(err)
	}
	facts, err = reader.Authorize(ctx, actor, project, false)
	return facts, false, socketScopeError(err)
}

func readProjectPresentation(ctx context.Context, tx *gorm.DB, project uuid.UUID, out *canvasapp.ProjectPresentation) error {
	facts, err := workspacepg.ReadCanvasProjectPresentation(ctx, tx, identitypg.AccountDisplayNames(tx), project)
	if err != nil {
		return socketScopeError(err)
	}
	*out = canvasapp.ProjectPresentation{
		MainCanvasID: facts.MainCanvasID, Name: facts.Name, OwnerName: facts.OwnerName, Archived: facts.Archived,
	}
	return nil
}

func socketScopeError(err error) error {
	if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) {
		return canvasapp.ErrNotFound
	}
	return err
}
