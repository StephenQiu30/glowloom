package aigateway

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

func (p *AgentGatewayProvider) embed(ctx context.Context, d application.Dispatch, key string) (domain.Receipt, error) {
	var in application.EmbeddingInput
	var out domain.Receipt
	if strings.TrimSpace(d.Route.BaseURL) == "" || strings.TrimSpace(d.Route.UpstreamModel) == "" || json.Unmarshal(d.Call.Raw, &in) != nil || in.Text == "" || d.Call.Model.MaxInput < 1 || d.Call.Model.MaxInput > 1<<31-1 {
		return out, application.ErrNotSent
	}
	instruction, err := application.EmbeddingInstruction(in.Purpose)
	if err != nil {
		return out, err
	}
	dimensions, limit := int32(domain.EmbeddingDimensions), int32(d.Call.Model.MaxInput)
	req := &contract.GatewayEmbeddingRequest{
		Identity:  &contract.Identity{ActorID: d.Call.Actor.String(), ScopeID: d.Call.Scope.String(), OrgID: d.Call.Scope.String()},
		RequestID: d.Attempt.String(), IdempotencyKey: d.Call.Key + ":attempt:" + d.Attempt.String(), ModelKey: d.Call.Model.Name, Values: []string{in.Text},
		TimeoutMs: time.Until(d.Call.Deadline).Milliseconds(), ModelReleaseID: d.Call.Model.ID.String(), FreezeID: d.Call.ID.String(),
		Candidates:          []*contract.GatewayCandidateChannel{buildGatewayCandidateProto(d.Route, key, d.Route.MaxConcurrency, d.Route.RPMLimit, false)},
		EmbeddingDimensions: &dimensions, MaxInputTokens: &limit, EmbeddingInstruction: &instruction,
	}
	if req.TimeoutMs <= 0 {
		return out, application.ErrNotSent
	}
	res, err := p.gateway.GenerateEmbedding(ctx, req)
	if err != nil {
		return out, err
	}
	if len(res.GetEmbeddings()) != 1 || res.GetProviderRequestID() == "" || len(res.GetProviderRequestID()) > 256 {
		return out, domain.ErrUnknown
	}
	usage, err := convertGatewayUsage(res.GetUsage())
	if err != nil || usage.Input <= 0 || usage.Input > d.Call.Model.MaxInput || usage.Input != res.GetUsage().GetTotalTokens() || usage.Output != 0 || usage.CacheRead != 0 || usage.CacheWrite != 0 || usage.Reasoning != 0 {
		return out, domain.ErrUnknown
	}
	raw, err := json.Marshal(res.GetEmbeddings()[0].GetValues())
	if err != nil {
		return out, domain.ErrUnknown
	}
	vector, err := domain.EmbeddingVector(raw)
	if err != nil {
		return out, domain.ErrUnknown
	}
	out.Body, err = json.Marshal(vector)
	if err != nil {
		return out, domain.ErrUnknown
	}
	out.UpstreamID = res.ProviderRequestID
	out.Usage = usage
	out.PurchaseMicros, err = d.Route.Purchase.Cost(usage)
	return out, err
}
