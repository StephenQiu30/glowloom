// Package agent wires Agent authority to existing workspace services.
package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type projectAuthorizer interface {
	Authorize(context.Context, identity.Principal, uuid.UUID, bool) (workspace.ProjectContentAccess, error)
}
type controlAccess struct{ request, worker projectAuthorizer }

func (a controlAccess) AuthorizeRequest(ctx context.Context, actor identity.Principal, pid uuid.UUID, write bool) error {
	_, err := a.request.Authorize(ctx, actor, pid, write)
	return businessError(err)
}
func (a controlAccess) AuthorizeWorker(ctx context.Context, actor identity.Principal, pid uuid.UUID) error {
	_, err := a.worker.Authorize(ctx, actor, pid, true)
	return businessError(err)
}

// ProvideControlAccess binds permission checks to the consuming transaction.
func ProvideControlAccess(tx *gorm.DB) app.ControlAccess {
	return controlAccess{request: scopewire.ProvideProjectContentAccess(tx), worker: scopewire.ProvideWorkerProjectContentAccess(tx)}
}
