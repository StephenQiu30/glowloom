package agent

import (
	"context"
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
			container, err := workerNavigation(tx).EnsureIndependentCreation(ctx, actor)
			if err != nil {
				return businessError(err)
			}
			// One private container can receive conversations from distinct source projects.
			key = uuid.NewSHA1(key, project[:])
			project = container.ID
		}
		name := []rune(strings.TrimSpace(title))
		if len(name) > 128 {
			name = name[:128]
		}
		doc, err := canvasService(tx).Create(ctx, actor, project, key.String(), canvas.CreateInput{Name: string(name)})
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
func canvasTargetScope(ctx context.Context, db *gorm.DB, source domain.Scope) (domain.Scope, error) {
	if source.CanvasID == nil {
		return source, nil
	}
	var target domain.Scope
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		location, err := canvasService(tx).Locate(ctx, agentapp.Principal(source), *source.CanvasID)
		if err != nil {
			return businessError(err)
		}
		target, err = authorizedCanvasScope(tx, source, location)
		return err
	})
	return target, err
}

func authorizedCanvasScope(tx *gorm.DB, source domain.Scope, location canvas.Location) (domain.Scope, error) {
	if location.ProjectID == source.ProjectID && location.ScopeID == source.ScopeID {
		return source, nil
	}
	// Only the author's independent personal project can cross scopes.
	var owner struct{ OrgID uuid.UUID }
	row := tx.Raw(`SELECT p.org_id FROM workspace.project p
		JOIN workspace.creation_scope s ON s.id=p.owner_scope_id
		WHERE p.id=? AND s.id=? AND s.kind='personal' AND s.owner_user_id=?
		AND p.independent_media AND p.status='active' AND NOT p.is_delete`,
		location.ProjectID, location.ScopeID, source.ActorID).Scan(&owner)
	if row.Error != nil {
		return domain.Scope{}, row.Error
	}
	if row.RowsAffected != 1 {
		return domain.Scope{}, domain.ErrNotFound
	}
	source.ProjectID, source.ScopeID, source.OrgID = location.ProjectID, location.ScopeID, owner.OrgID
	return source, nil
}

// Project mutations require the bound work and its source project to coincide.
// Cross-scope conversations can read source facts and edit their bound canvas.
func requireSourceWriteTarget(ctx context.Context, tx *gorm.DB, source domain.Scope) error {
	target, err := canvasTargetScope(ctx, tx, source)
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
