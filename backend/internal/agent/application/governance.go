package application

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// GovernanceReader rechecks the operator's current project access on each read.
type GovernanceReader interface {
	ReadAuthority(context.Context, identity.Principal, uuid.UUID, uuid.UUID) (domain.Authority, error)
	ReviewRun(context.Context, identity.Principal, uuid.UUID, uuid.UUID) (RunReview, error)
}

// RunReview separates user decisions, Agent acknowledgements, business acceptance
// and the root ledger. It deliberately excludes prompts, pricing rules and suppliers.
type RunReview struct {
	RunID     uuid.UUID        `json:"runId" binding:"required"`
	Decisions []DecisionReview `json:"decisions" binding:"required"`
	Cost      *RunChargeReview `json:"cost,omitempty"`
}

// RunChargeReview is expressed in micro-CNY and covers the entire run.
type RunChargeReview struct {
	PendingMicros int64 `json:"pendingMicros" binding:"required"`
	SettledMicros int64 `json:"settledMicros" binding:"required"`
}

// DecisionReview is an immutable decision paired with its actual application
// receipt and the confirmation recorded on that exact continuation, if any.
type DecisionReview struct {
	ID                uuid.UUID  `json:"id" binding:"required"`
	ProposalID        *uuid.UUID `json:"proposalId,omitempty"`
	Revision          int64      `json:"revision" binding:"required"`
	Action            string     `json:"action" binding:"required" enums:"approve,reject,stop,pause,resume"`
	Delivery          string     `json:"delivery" binding:"required" enums:"pending,applied,superseded"`
	ExecutionRevision *int64     `json:"executionRevision,omitempty"`
	Confirmation      string     `json:"confirmation,omitempty" enums:"in_flight,completed,failed,unknown"`
}
