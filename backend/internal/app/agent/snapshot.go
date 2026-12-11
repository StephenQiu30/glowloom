package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
)

func (b *Boundary) projectSnapshot(ctx context.Context, s domain.Scope) (map[string]any, error) {
	var out map[string]any
	err := b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		actor := application.Principal(s)
		access := scopewire.ProvideWorkerProjectContentAccess(tx)
		project, err := access.Authorize(ctx, actor, s.ProjectID, false)
		if err != nil {
			return err
		}
		if project.OwnerScopeID != s.ScopeID {
			return domain.ErrGrant
		}
		canvases, err := canvasService(tx).List(ctx, actor, s.ProjectID)
		if err != nil {
			return err
		}
		script, err := scriptService(tx).Workspace(ctx, scriptwire.Actor(actor), s.ProjectID)
		if err != nil {
			return err
		}
		memory, err := workspacepg.ReadActiveProjectMemories(tx, s.ProjectID)
		if err != nil {
			return err
		}
		facts, err := access.ReadProjectSettings(ctx, project)
		if err != nil {
			return err
		}
		out = map[string]any{
			"canvases": canvases, "script": script, "project": facts,
			"project_memory": memory, "project_memory_version": workspacepg.ProjectMemoryVersion(memory),
		}
		if s.CanvasID != nil {
			for _, doc := range canvases {
				if doc.ID == *s.CanvasID {
					out["active_canvas"] = doc
					return nil
				}
			}
			target, err := canvasTargetScope(ctx, tx, s)
			if err != nil {
				return err
			}
			doc, err := canvasService(tx).Get(ctx, application.Principal(target), *s.CanvasID)
			if err != nil {
				return businessError(err)
			}
			out["active_canvas"] = doc
		}
		return nil
	})
	return out, err
}

func (b *Boundary) runSnapshot(ctx context.Context, g domain.Grant) (any, error) {
	g, err := b.Store.ValidateGrant(ctx, g)
	if err != nil {
		return nil, err
	}
	authority, err := b.Store.CurrentAuthority(ctx, g.RootRunID)
	if err != nil {
		return nil, err
	}
	view, err := b.projectSnapshot(ctx, g.Scope)
	if err != nil {
		return nil, err
	}
	deliveries, err := shotDeliverySnapshot(ctx, b.db.WithContext(ctx), g)
	if err != nil {
		return nil, err
	}
	view["shot_deliveries"] = deliveries
	completion, err := goalCompletion(authority.GoalContract, deliveries)
	if err != nil {
		return nil, err
	}
	cost, err := b.Store.CostSnapshot(ctx, g.RootRunID)
	if err != nil {
		return nil, err
	}
	view["goal_contract"] = authority.GoalContract
	view["goal_completion"] = completion
	operations, err := productionOperationsSnapshot(ctx, b.db.WithContext(ctx), g)
	if err != nil {
		return nil, err
	}
	view["production_operations"] = operations
	view["cost"] = cost
	return view, nil
}

// ActiveProjectMemory reads currently confirmed L3 project constraints and version hash.
func (b *Boundary) ActiveProjectMemory(ctx context.Context, projectID uuid.UUID) (any, string, error) {
	items, err := workspacepg.ReadActiveProjectMemories(b.db.WithContext(ctx), projectID)
	if err != nil {
		return nil, "", err
	}
	return items, workspacepg.ProjectMemoryVersion(items), nil
}

// ActiveProjectEvidenceVersion reads the owning evidence projection version.
func (b *Boundary) ActiveProjectEvidenceVersion(ctx context.Context, projectID uuid.UUID) (string, error) {
	return evidencepg.ActiveProjectVersion(ctx, b.db, projectID)
}
