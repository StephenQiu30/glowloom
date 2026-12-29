package application

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// PoolAuthority owns the approval record. Neither the selection made by the
// executor nor a supplier's self-reported model can establish a purchase rate.
type PoolAuthority interface {
	ApprovedRoute(context.Context, uuid.UUID, uuid.UUID) (domain.Route, time.Time, error)
	FailApprovedDispatch(context.Context, Dispatch, error) (domain.Record, error)
}

// GatewayCandidate carries one active candidate route in an authorization snapshot.
type GatewayCandidate struct {
	PurchaseID      uuid.UUID
	ValidForMS      int64
	MemberReleaseID uuid.UUID
	Preference      int
	Attempt         uuid.UUID
	Route           domain.Route
	Concurrency     int32
	RequestsPerMin  int32
}

// GatewayPlan is the authorized freeze and candidate channel list for a single request.
type GatewayPlan struct {
	Authority       PoolAuthority `json:"-"`
	SnapshotHash    string
	Strategy        string
	MaxAttempts     int
	Model           domain.Model
	FreezeID        uuid.UUID
	Candidates      []GatewayCandidate
	DeadlineMS      int64
	MaxOutputTokens int64
}
