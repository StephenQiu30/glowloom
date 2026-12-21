package agent

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentapp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"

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
		if _, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, actor, project, true); err != nil {
			return businessError(err)
		}
		key := uuid.NewSHA1(request, []byte("agent:personal-canvas"))
		useContainer := false
		if scope.Kind != "personal" {
			if scope.Kind != "team" {
				return domain.ErrPrivateCanvasTargetRequired
			}
			mapping := pgworkspace.NewScopeStore(tx, func(db *gorm.DB) workspace.ActorAccess { return pgidentity.NewStore(db) })
			personalID, err := mapping.PersonalScopeID(ctx, actor.ID)
			if errors.Is(err, workspacesource.ErrScopeNotFound) {
				return domain.ErrPrivateCanvasTargetRequired
			}
			if err != nil {
				return businessError(err)
			}
			personal, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, personalID, true)
			if err != nil {
				return businessError(err)
			}
			if personal.Kind != "personal" || personal.OwnerUserID == nil || *personal.OwnerUserID != actor.ID {
				return domain.ErrPrivateCanvasTargetRequired
			}
			actor.ScopeID, actor.OrgID = personal.ID, personal.PhysicalScopeID
			useContainer = true
			// One private container can receive conversations from distinct source projects.
			key = uuid.NewSHA1(key, project[:])
		} else if b.canvasBindings != nil {
			// Personal home creation already starts in the hidden media project.
			facts, err := pgworkspace.ReadProjectCanvasScope(ctx, tx, project)
			if err != nil {
				return businessError(err)
			}
			useContainer = facts.IndependentMedia
		}
		if useContainer {
			container, err := workerNavigation(tx).EnsureIndependentCreation(ctx, actor)
			if err != nil {
				return businessError(err)
			}
			if scope.Kind == "personal" && container.ID != project {
				return domain.ErrNotFound
			}
			project = container.ID
			if b.canvasBindings != nil && container.CanvasID == uuid.Nil {
				registrar, ok := b.canvasBindings.(workspace.ProjectCanvasProvisioner)
				if !ok {
					return domain.ErrUnavailable
				}
				main := uuid.NewSHA1(project, []byte("independent-media/root"))
				state, err := registrar.RegisterProject(ctx, canvas.ProjectRegistration{ProjectID: project, CanvasID: main, ScopeID: actor.ScopeID, OrgID: actor.OrgID, Name: container.Name, OperationID: uuid.NewSHA1(project, []byte("initial-canvas/"+main.String()))})
				if err != nil {
					return businessError(err)
				}
				if state != canvas.ProjectRegistered {
					return domain.ErrConflict
				}
				if err := pgworkspace.BindPersonalContainer(tx, actor, project, main); err != nil {
					return businessError(err)
				}
			}
		}
		name := []rune(strings.TrimSpace(title))
		if len(name) > 128 {
			name = name[:128]
		}
		// A nil RawMessage would become an invalid JSON null at the Canvas RPC boundary.
		doc, err := b.production(tx).Create(ctx, actor, project, key.String(), canvas.CreateInput{Name: string(name), Scope: []byte(`{}`)})
		if err != nil {
			return businessError(err)
		}
		canvasID = &doc.ID
		return nil
	})
	return canvasID, err
}

// canvasTargetScope resolves only the work being edited. Source reads, grants
// and billing retain their original project and scope.
func (b *Boundary) canvasTargetScope(ctx context.Context, db *gorm.DB, source domain.Scope) (domain.Scope, error) {
	if source.CanvasID == nil {
		return source, nil
	}
	var target domain.Scope
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var location canvas.Location
		var err error
		if b.canvasBindings != nil {
			location, err = b.canvasBindings.ReadDocumentBinding(ctx, *source.CanvasID)
		} else {
			location, err = canvasService(tx).Locate(ctx, agentapp.Principal(source), *source.CanvasID)
		}
		if err != nil {
			return businessError(err)
		}
		target, err = authorizedCanvasScope(ctx, tx, source, location)
		return err
	})
	return target, err
}

func authorizedCanvasScope(ctx context.Context, tx *gorm.DB, source domain.Scope, location canvas.Location) (domain.Scope, error) {
	if location.ProjectID == source.ProjectID && location.ScopeID == source.ScopeID {
		return source, nil
	}
	// Only the author's independent personal project can cross scopes.
	orgID, err := pgworkspace.IndependentProjectOrganization(ctx, tx, source.ActorID, location.ScopeID, location.ProjectID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Scope{}, domain.ErrNotFound
	}
	if err != nil {
		return domain.Scope{}, err
	}
	source.ProjectID, source.ScopeID, source.OrgID = location.ProjectID, location.ScopeID, orgID
	return source, nil
}

// Project mutations require the bound work and its source project to coincide.
// Cross-scope conversations can read source facts and edit their bound canvas.
func (b *Boundary) requireSourceWriteTarget(ctx context.Context, tx *gorm.DB, source domain.Scope) error {
	target, err := b.canvasTargetScope(ctx, tx, source)
	if err != nil {
		return err
	}
	if target.ProjectID != source.ProjectID {
		return domain.ErrBlocked
	}
	return nil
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
