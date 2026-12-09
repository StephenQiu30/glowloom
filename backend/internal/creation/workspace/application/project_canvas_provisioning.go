package application

import (
	"context"
	"errors"

	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const ProjectCanvasProvisionTopic = "glowloom.workspace.project_canvas_provision"

type ProjectProvisioning struct {
	Actor       identity.Principal
	OperationID uuid.UUID
	Project     domain.Project
	State       string
}

type ProjectProvisioningSource interface {
	ReadProjectProvisioning(context.Context, uuid.UUID) (ProjectProvisioning, error)
	PublishProjectProvisioning(context.Context, ProjectProvisioning) error
	BeginProjectProvisioningAbort(context.Context, uuid.UUID) (bool, error)
	FinishProjectProvisioningAbort(context.Context, uuid.UUID) error
}

type ProjectCanvasProvisioner interface {
	RegisterProject(context.Context, canvas.ProjectRegistration) (canvas.ProjectRegistrationState, error)
	AbortProject(context.Context, canvas.ProjectRegistration) (canvas.ProjectRegistrationState, error)
}

type ProjectProvisioningWorker struct {
	source ProjectProvisioningSource
	canvas ProjectCanvasProvisioner
}

func NewProjectProvisioningWorker(source ProjectProvisioningSource, canvas ProjectCanvasProvisioner) *ProjectProvisioningWorker {
	return &ProjectProvisioningWorker{source: source, canvas: canvas}
}

// Execute can replay any failed delivery using the original operation ID.
// Backend holds the project invisible until Canvas returns a durable receipt.
func (w *ProjectProvisioningWorker) Execute(ctx context.Context, operation uuid.UUID) error {
	record, err := w.source.ReadProjectProvisioning(ctx, operation)
	if err != nil {
		return err
	}
	target := canvas.ProjectRegistration{
		OperationID: record.OperationID, ProjectID: record.Project.ID, CanvasID: record.Project.CanvasID,
		OrgID: record.Project.OrgID, ScopeID: record.Actor.ScopeID, Name: record.Project.Name,
	}
	switch record.State {
	case "created", "failed":
		return nil
	case "pending":
		state, err := w.canvas.RegisterProject(ctx, target)
		if err != nil {
			return err
		}
		if state == canvas.ProjectRegistered {
			err := w.source.PublishProjectProvisioning(ctx, record)
			if err == nil {
				return nil
			}
			if !errors.Is(err, identity.ErrForbidden) && !errors.Is(err, workspacesource.ErrScopeNotFound) &&
				!errors.Is(err, identity.ErrSessionInvalid) && !errors.Is(err, workspacesource.ErrStylePresetNotFound) &&
				!errors.Is(err, workspacesource.ErrStylePresetMismatch) && !errors.Is(err, workspacesource.ErrProjectProvisioningFailed) {
				return err
			}
		} else if state != canvas.ProjectAborted {
			return workspacesource.ErrProjectDependencyUnavailable
		}
		started, err := w.source.BeginProjectProvisioningAbort(ctx, operation)
		if err != nil || !started {
			return err
		}
	case "aborting":
	default:
		return workspacesource.ErrProjectDependencyUnavailable
	}
	state, err := w.canvas.AbortProject(ctx, target)
	if err != nil {
		return err
	}
	if state != canvas.ProjectAborted {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return w.source.FinishProjectProvisioningAbort(ctx, operation)
}
