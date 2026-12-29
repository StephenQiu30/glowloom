package aigateway

import (
	"context"

	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

func wireGatewayMember(model domain.Model, candidate pg.AgentDispatchCandidate) *contract.GatewayCandidateChannel {
	wire := textCandidate(model, candidate.Route, uuid.Nil, "")
	wire.AuthorizedAttemptID = nil
	wire.ChannelID = candidate.Route.Supplier.String()
	wire.MemberReleaseID = candidate.MemberReleaseID.String()
	wire.CredentialVersion = candidate.Route.Credential.String() + ":" + wire.MemberReleaseID
	wire.PurchaseVersionID = candidate.PurchaseID.String()
	wire.Weight = int32(candidate.Preference)
	return wire
}

// PreviewGateway runs the same deferred selector as execution with no secrets.
func (r *Runtime) PreviewGateway(ctx context.Context, plan pg.AgentDispatchPlan, seed uuid.UUID) (contract.GatewayDecision, error) {
	if r == nil || r.AgentGateway == nil {
		return contract.GatewayDecision{}, domain.ErrUnavailable
	}
	in := contract.GatewayPreviewInput{Strategy: plan.Strategy, Seed: seed.String(), ExpectedBusyMS: plan.DeadlineMS}
	for _, c := range plan.Candidates {
		in.Candidates = append(in.Candidates, wireGatewayMember(plan.Model, c))
	}
	result, err := r.AgentGateway.PreviewGateway(ctx, in)
	if err != nil {
		return contract.GatewayDecision{}, domain.ErrUnavailable
	}
	return result, nil
}

// InspectGateway asks the executor for a bounded view, keeping Go out of its database.
func (r *Runtime) InspectGateway(ctx context.Context, id string) (contract.GatewayInspection, error) {
	if r == nil || r.AgentGateway == nil {
		return contract.GatewayInspection{}, domain.ErrUnavailable
	}
	return r.AgentGateway.InspectGateway(ctx, id)
}
