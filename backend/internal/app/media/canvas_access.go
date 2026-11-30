// Package media wires media authority and cross-module dependencies.
package media

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

func navigation(tx *gorm.DB) *pgworkspace.Store {
	return pgworkspace.NewScopedStore(tx, scopewire.ProvideRequestScopeAccess, nil, nil)
}

func (a canvasProjectAccess) ReadProjectPresentation(ctx context.Context, actor identity.Principal, id uuid.UUID) (canvasapp.ProjectPresentation, error) {
	facts, err := navigation(a.tx).ReadProjectNavigation(ctx, actor, id)
	if err != nil {
		return canvasapp.ProjectPresentation{}, err
	}
	return canvasapp.ProjectPresentation(facts), nil
}

func (a canvasProjectAccess) MarkProjectContentChanged(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	return navigation(a.tx).MarkProjectContentChanged(ctx, actor, id)
}

// canvasProjectAccess is the legacy Canvas composition adapter. Its Principal
// contract stays separate when Media consumes its own minimal Actor reference.
type canvasProjectAccess struct{ mediaScopeAccess }

// canvasScopedAccess preserves the injected media authorization for internal consumers.
type canvasScopedAccess struct {
	mediaapp.ScopeAccess
	tx *gorm.DB
}

// NewWorkerCanvasProjectAccess binds internal canvas consumers to worker scope checks.
func NewWorkerCanvasProjectAccess(tx *gorm.DB) canvasapp.ProjectAccess {
	return canvasProjectAccess{mediaScopeAccess{tx: tx, worker: true}}
}

// NewCanvasProjectAccessWithScope preserves the caller's authorization factory and adds workspace presentation ports.
func NewCanvasProjectAccessWithScope(tx *gorm.DB, access mediaapp.ScopeAccess) canvasapp.ProjectAccess {
	return canvasScopedAccess{ScopeAccess: access, tx: tx}
}

func (a canvasScopedAccess) ReadProjectPresentation(ctx context.Context, actor identity.Principal, id uuid.UUID) (canvasapp.ProjectPresentation, error) {
	if err := a.AuthorizeProject(ctx, actor, id, false); err != nil {
		return canvasapp.ProjectPresentation{}, err
	}
	return (canvasProjectAccess{mediaScopeAccess{tx: a.tx}}).ReadProjectPresentation(ctx, actor, id)
}

func (a canvasScopedAccess) MarkProjectContentChanged(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	return navigation(a.tx).MarkProjectContentChanged(ctx, actor, id)
}

func (a canvasProjectAccess) AuthorizeProject(ctx context.Context, actor identity.Principal, id uuid.UUID, write bool) error {
	return a.mediaScopeAccess.AuthorizeProject(ctx, Actor(actor), id, write)
}
func (a canvasProjectAccess) AuthorizeCopyTarget(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	return a.mediaScopeAccess.AuthorizeCopyTarget(ctx, Actor(actor), id)
}
func (a canvasScopedAccess) AuthorizeProject(ctx context.Context, actor identity.Principal, id uuid.UUID, write bool) error {
	return a.ScopeAccess.AuthorizeProject(ctx, Actor(actor), id, write)
}
func (a canvasScopedAccess) AuthorizeCopyTarget(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	return a.ScopeAccess.AuthorizeCopyTarget(ctx, Actor(actor), id)
}
