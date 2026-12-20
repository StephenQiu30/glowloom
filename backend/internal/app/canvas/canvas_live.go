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
		check, err := auth.PrepareSocketAccess(ctx, r, csrf)
		if err != nil {
			return canvasapp.AccessAdmission{}, err
		}
		admission := canvasapp.AccessAdmission{ProjectID: project, DocumentID: document}
		err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			// Credentials and membership are rechecked in one transaction on
			// every admission, including the final recheck before a write.
			tx = tx.Session(&gorm.Session{DisableNestedTransaction: true})
			session := identitypg.NewSocketSession(tx)
			defer session.Close()
			actor, expiry, err := check(session)
			if err != nil {
				return err
			}
			if expiry.IsZero() {
				return identity.ErrSessionInvalid
			}
			admission.ExpiresAt = expiry
			store := workspacepg.NewRequestScopeStore(tx, func(owner *gorm.DB) workspaceapp.SessionActorAccess {
				return session.In(owner)
			})
			reader := workspacepg.NewScopedProjectContentAccessStore(tx, workspaceapp.NewRequestScopeAccess(store, time.Now))
			facts, writable, err := socketProjectAccess(func(write bool) (workspacepg.CanvasProjectAccess, error) {
				return reader.AuthorizeCanvasInScope(ctx, actor, scope, project, write, identitypg.AccountDisplayNames(tx))
			})
			if err != nil {
				return err
			}
			actor.ScopeID, actor.OrgID = facts.OwnerScopeID, facts.OrgID
			admission.Actor, admission.Writable = actor, writable
			admission.Presentation = canvasPresentation(facts.Presentation)
			admission.Versions = []canvasapp.AuthorityVersion{
				{Kind: "account", Subject: actor.ID, Revision: actor.CredentialEpoch},
				{Kind: "platform_account", Subject: actor.ID, Revision: actor.PlatformEpoch},
				{Kind: "session", Subject: actor.SessionID, Revision: 1},
				{Kind: "project", Subject: project, Revision: facts.Revision},
			}
			team, err := canvasScopeVersions(actor.ID, scope, facts.Epochs)
			if err != nil {
				return err
			}
			admission.Versions, err = canvasapp.OrderedAuthorityVersions(append(admission.Versions, team...))
			return err
		})
		if err != nil {
			return canvasapp.AccessAdmission{}, err
		}
		if !admission.ExpiresAt.After(time.Now()) {
			return canvasapp.AccessAdmission{}, identity.ErrAccessExpired
		}
		return admission, nil
	}
}

func authorizeSocketProject(ctx context.Context, tx *gorm.DB, actor identity.Principal, project uuid.UUID) (workspaceapp.ProjectContentAccess, bool, error) {
	reader := scopewire.ProvideProjectContentAccess(tx)
	return socketProjectAccess(func(write bool) (workspaceapp.ProjectContentAccess, error) {
		return reader.Authorize(ctx, actor, project, write)
	})
}

func socketProjectAccess[T any](check func(bool) (T, error)) (T, bool, error) {
	facts, err := check(true)
	if err == nil {
		return facts, true, nil
	}
	if !errors.Is(err, workspacesource.ErrScopeNotFound) && !errors.Is(err, workspacedomain.ErrProjectStateConflict) && !errors.Is(err, identity.ErrForbidden) {
		return facts, false, socketScopeError(err)
	}
	facts, err = check(false)
	return facts, false, socketScopeError(err)
}

func readProjectPresentation(ctx context.Context, tx *gorm.DB, project uuid.UUID, out *canvasapp.ProjectPresentation) error {
	facts, err := workspacepg.ReadCanvasProjectPresentation(ctx, tx, identitypg.AccountDisplayNames(tx), project)
	if err != nil {
		return socketScopeError(err)
	}
	*out = canvasPresentation(facts)
	return nil
}

func canvasPresentation(facts workspacepg.CanvasProjectPresentation) canvasapp.ProjectPresentation {
	return canvasapp.ProjectPresentation{
		MainCanvasID: facts.MainCanvasID, Name: facts.Name, OwnerName: facts.OwnerName, Archived: facts.Archived,
	}
}

func socketScopeError(err error) error {
	if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) {
		return canvasapp.ErrNotFound
	}
	return err
}
