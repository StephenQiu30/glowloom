package application

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ProjectAccess checks the current request or durable worker actor in the caller transaction.
// Quote snapshot persistence requires write authorization to check project
// eligibility under a write lock held until the caller transaction finishes.
type ProjectAccess interface {
	AuthorizeOperation(context.Context, identity.Principal, uuid.UUID, bool) error
}

// PlatformAccess checks request sessions and the durable actor of a managed trial.
type PlatformAccess interface {
	CheckPlatformSession(context.Context, identity.Principal, func() time.Time) error
	LockActivePlatformAdmin(context.Context, uuid.UUID) (bool, error)
}

// ErrExecutionAuthorityRevoked stops execution without retrying or dropping supplier facts.
var ErrExecutionAuthorityRevoked = errors.New("operation execution authority revoked")
