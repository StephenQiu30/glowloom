package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"

	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
)

// CreatePersonalCanvas binds standalone Agent creation to an owner-only project canvas.
func (b *Boundary) CreatePersonalCanvas(ctx context.Context, actor identity.Principal, project, request uuid.UUID, title string) (*uuid.UUID, error) {
	var canvasID *uuid.UUID
	err := b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		scope, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, actor.ScopeID, true)
		if err != nil {
			return businessError(err)
		}
		if scope.PhysicalScopeID != actor.OrgID {
			return domain.ErrNotFound
		}
		if scope.Kind != "personal" {
			return nil
		}
		name := []rune(strings.TrimSpace(title))
		if len(name) > 128 {
			name = name[:128]
		}
		key := uuid.NewSHA1(request, []byte("agent:personal-canvas"))
		doc, err := canvasService(tx).Create(ctx, actor, project, key.String(), canvas.CreateInput{Name: string(name)})
		if err != nil {
			return businessError(err)
		}
		canvasID = &doc.ID
		return nil
	})
	return canvasID, err
}

type workerNavigationScope struct{ tx *gorm.DB }

func (s workerNavigationScope) Resolve(ctx context.Context, a identity.Principal, id uuid.UUID, write bool) (workspacedomain.Scope, error) {
	if id != a.ScopeID {
		return workspacedomain.Scope{}, workspacesource.ErrScopeNotFound
	}
	scope, err := scopewire.ProvideScopeAccess(s.tx).Resolve(ctx, a.ID, id, write)
	if err != nil {
		return scope, err
	}
	if scope.PhysicalScopeID != a.OrgID {
		return workspacedomain.Scope{}, workspacesource.ErrScopeNotFound
	}
	return scope, nil
}
func workerNavigation(tx *gorm.DB) *pgworkspace.Store {
	return pgworkspace.NewScopedStore(tx, func(inner *gorm.DB) workspace.RequestScopeResolver { return workerNavigationScope{inner} }, nil, nil)
}

type canvasAccess struct {
	canvas.ProjectAccess
	tx *gorm.DB
}

func newCanvasAccess(tx *gorm.DB) canvas.ProjectAccess {
	return canvasAccess{ProjectAccess: mediawire.NewWorkerCanvasProjectAccess(tx), tx: tx}
}
func (a canvasAccess) ReadProjectPresentation(ctx context.Context, actor identity.Principal, id uuid.UUID) (canvas.ProjectPresentation, error) {
	facts, err := workerNavigation(a.tx).ReadProjectNavigation(ctx, actor, id)
	if err != nil {
		return canvas.ProjectPresentation{}, err
	}
	return canvas.ProjectPresentation(facts), nil
}
func (a canvasAccess) MarkProjectContentChanged(ctx context.Context, actor identity.Principal, id uuid.UUID) error {
	return workerNavigation(a.tx).MarkProjectContentChanged(ctx, actor, id)
}
