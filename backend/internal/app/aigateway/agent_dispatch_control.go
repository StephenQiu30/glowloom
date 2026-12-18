package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// DispatchControlPlane exposes Go-owned model catalog, credential unsealing,
// and wallet freeze/settlement to the standalone Agent AI Runtime Gateway.
type DispatchControlPlane struct {
	runtime *Runtime
}

// DispatchControlPlane returns the gRPC control plane backed by this Runtime.
func (r *Runtime) DispatchControlPlane() agentgrpc.DispatchControlPlane {
	if r == nil {
		return nil
	}
	return &DispatchControlPlane{runtime: r}
}

// ResolveDispatchPlan validates caller identity, freezes worst-case credits in ai.account/ai.hold,
// and returns unsealed active candidate routes for the Agent Runtime Gateway.
func (d *DispatchControlPlane) ResolveDispatchPlan(ctx context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil || d.runtime.Keys == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	actorID, err := uuid.Parse(strings.TrimSpace(req.GetIdentity().GetActorId()))
	if err != nil || actorID == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid actor_id")
	}
	orgID, err := uuid.Parse(strings.TrimSpace(req.GetIdentity().GetOrgId()))
	if err != nil || orgID == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid org_id")
	}
	scopeID, err := uuid.Parse(strings.TrimSpace(req.GetIdentity().GetScopeId()))
	if err != nil || scopeID == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid scope_id")
	}
	var projectID uuid.UUID
	if raw := strings.TrimSpace(req.GetIdentity().GetProjectId()); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid project_id")
		}
		projectID = parsed
	}
	var runID uuid.UUID
	if raw := strings.TrimSpace(req.GetRunId()); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid run_id")
		}
		runID = parsed
	}
	var dispatchID uuid.UUID
	if raw := strings.TrimSpace(req.GetDispatchId()); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid dispatch_id")
		}
		dispatchID = parsed
	}

	actor := identity.Principal{ID: actorID, OrgID: orgID, ScopeID: scopeID}
	input := pg.AgentDispatchPlanInput{
		Actor:           actorID,
		Scope:           scopeID,
		Project:         projectID,
		Run:             runID,
		DispatchID:      dispatchID,
		IdempotencyKey:  strings.TrimSpace(req.GetIdempotencyKey()),
		InputHash:       strings.TrimSpace(req.GetInputHash()),
		ModelKey:        strings.TrimSpace(req.GetModelKey()),
		Capability:      strings.TrimSpace(req.GetCapability()),
		MaxOutputTokens: req.GetMaxOutputTokens(),
	}
	plan, err := d.resolveRunDispatchPlan(ctx, actor, input)
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}

	candidates := make([]*agentpb.GatewayCandidateChannel, 0, len(plan.Candidates))
	for _, cand := range plan.Candidates {
		apiKey, openErr := unsealRouteAPIKey(d.runtime.Keys, cand.Route)
		if openErr != nil {
			continue
		}
		candidates = append(candidates, buildGatewayCandidateProto(cand.Route, apiKey, cand.Concurrency, cand.RequestsPerMin, plan.Model.Stream))
	}
	if len(candidates) == 0 {
		return nil, status.Error(codes.Unavailable, "no decryptable active model channels available")
	}

	return &agentpb.ResolveDispatchPlanResponse{
		ModelReleaseId:  plan.Model.ID.String(),
		FreezeId:        plan.FreezeID.String(),
		Candidates:      candidates,
		DeadlineMs:      plan.DeadlineMS,
		MaxOutputTokens: plan.MaxOutputTokens,
	}, nil
}

func (d *DispatchControlPlane) resolveRunDispatchPlan(ctx context.Context, actor identity.Principal, input pg.AgentDispatchPlanInput) (pg.AgentDispatchPlan, error) {
	// This Agent-to-Go RPC carries a durable run identity. Its service token is
	// authenticated by the gRPC server; there is no end-user HTTP session here.
	if input.Run == uuid.Nil || input.Project == uuid.Nil || (input.Capability != "" && input.Capability != "text") {
		return pg.AgentDispatchPlan{}, domain.ErrForbidden
	}
	var plan pg.AgentDispatchPlan
	err := d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, input.Project, true)
		if err != nil || access.OwnerScopeID != input.Scope || access.OrgID != actor.OrgID {
			return domain.ErrForbidden
		}
		var run struct {
			Scope          []byte
			ModelSelection []byte
		}
		q := tx.Raw(`SELECT scope,model_selection FROM agent_business.run_authorization
 WHERE root_run_id=? AND NOT barrier AND NOT terminal FOR SHARE`, input.Run).Scan(&run)
		if q.Error != nil {
			return q.Error
		}
		var scope agentdomain.Scope
		if q.RowsAffected != 1 || json.Unmarshal(run.Scope, &scope) != nil ||
			scope.ActorID != actor.ID || scope.OrgID != actor.OrgID || scope.ScopeID != input.Scope || scope.ProjectID != input.Project {
			return domain.ErrForbidden
		}
		if err := agentpg.ValidatePinnedSkills(tx, input.Run, scope); err != nil {
			return domain.ErrForbidden
		}
		var selection struct {
			ModelKey  string    `json:"model_key"`
			ReleaseID uuid.UUID `json:"release_id"`
			MaxTokens int64     `json:"max_tokens"`
		}
		if json.Unmarshal(run.ModelSelection, &selection) != nil || selection.ModelKey != input.ModelKey || selection.MaxTokens <= 0 {
			return domain.ErrForbidden
		}
		input.ModelRelease = selection.ReleaseID
		if input.MaxOutputTokens <= 0 || input.MaxOutputTokens > selection.MaxTokens {
			input.MaxOutputTokens = selection.MaxTokens
		}
		authorized := func(_ context.Context, _ *gorm.DB, caller identity.Principal, scopeID, projectID uuid.UUID, admin bool) error {
			if admin || caller.ID != scope.ActorID || scopeID != scope.ScopeID || projectID != scope.ProjectID {
				return domain.ErrForbidden
			}
			return nil // The caller, project and admitted run are locked by the enclosing transaction.
		}
		store := pg.New(tx, actor, authorized).WithRunLimit(ApprovedRunLimit)
		plan, err = store.ResolveAgentDispatchPlan(ctx, input)
		return err
	})
	return plan, err
}

// SettleDispatch performs idempotent credit settlement, release, or reconciliation marking.
func (d *DispatchControlPlane) SettleDispatch(ctx context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	freezeID, err := uuid.Parse(strings.TrimSpace(req.GetFreezeId()))
	if err != nil || freezeID == uuid.Nil {
		return nil, status.Error(codes.InvalidArgument, "invalid freeze_id")
	}
	var scopeID uuid.UUID
	if raw := strings.TrimSpace(req.GetIdentity().GetScopeId()); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			return nil, status.Error(codes.InvalidArgument, "invalid scope_id")
		}
		scopeID = parsed
	}
	var attemptID uuid.UUID
	if raw := strings.TrimSpace(req.GetAttemptId()); raw != "" {
		attemptID, _ = uuid.Parse(raw)
	}
	var channelID uuid.UUID
	if raw := strings.TrimSpace(req.GetChannelId()); raw != "" {
		channelID, _ = uuid.Parse(raw)
	}

	var usage domain.Usage
	usageSource := "missing"
	if u := req.GetUsage(); u != nil {
		usage = domain.Usage{
			Input:      u.GetInputTokens(),
			CacheRead:  u.GetCachedInputTokens(),
			CacheWrite: u.GetCacheWriteTokens(),
			Output:     u.GetOutputTokens(),
			Reasoning:  u.GetReasoningTokens(),
		}
		if src := strings.TrimSpace(u.GetSource()); src != "" {
			usageSource = src
		}
	}

	store := pg.New(d.runtime.DB, identity.Principal{}, nil)
	res, err := store.SettleAgentDispatch(ctx, pg.AgentDispatchSettleInput{
		Scope:             scopeID,
		AttemptID:         attemptID,
		FreezeID:          freezeID,
		ChannelID:         channelID,
		ProviderRequestID: strings.TrimSpace(req.GetProviderRequestId()),
		Status:            strings.TrimSpace(req.GetStatus()),
		FinishReason:      strings.TrimSpace(req.GetFinishReason()),
		ErrorCode:         strings.TrimSpace(req.GetErrorCode()),
		UsageSource:       usageSource,
		Usage:             usage,
		RawUsageJSON:      req.GetRawUsageJson(),
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return &agentpb.SettleDispatchResponse{
		SettlementStatus: res.SettlementStatus,
		ReceiptId:        res.ReceiptID.String(),
	}, nil
}

func unsealRouteAPIKey(keys interface {
	Open(string, uuid.UUID, uuid.UUID, []byte) ([]byte, error)
}, route domain.Route) (string, error) {
	secret, err := keys.Open(route.KeyID, route.Supplier, route.Credential, route.Ciphertext)
	if err != nil {
		return "", err
	}
	defer clear(secret)
	var envelope struct {
		APIKey string `json:"api_key"`
	}
	if json.Unmarshal(secret, &envelope) != nil || envelope.APIKey == "" || strings.ContainsAny(envelope.APIKey, "\r\n\x00") {
		return "", domain.ErrUnavailable
	}
	return envelope.APIKey, nil
}

func buildGatewayCandidateProto(route domain.Route, apiKey string, concurrency, rpm int32, supportsStreaming bool) *agentpb.GatewayCandidateChannel {
	var pinned *string
	if tariff := route.Purchase.TextTariff; tariff != nil && tariff.VercelProvider != "" {
		pinned = &tariff.VercelProvider
	}
	return &agentpb.GatewayCandidateChannel{UpstreamProvider: pinned,
		ChannelId:           route.ID.String(),
		ProviderId:          route.Supplier.String(),
		Protocol:            mapRouteProtocolToGateway(route.Protocol, route.BaseURL),
		BaseUrl:             route.BaseURL,
		UpstreamModelId:     route.UpstreamModel,
		ApiKey:              apiKey,
		CredentialVersion:   fmt.Sprintf("%s:%s", route.Credential.String(), route.KeyID),
		PurchaseRevision:    strconv.FormatInt(route.PurchaseVersion, 10),
		Priority:            int32(route.Priority),
		QuotaGroupId:        route.Group,
		MaxConcurrency:      concurrency,
		RpmLimit:            rpm,
		AllowPrivateNetwork: false,
		SupportsStreaming:   supportsStreaming,
	}
}

func mapRouteProtocolToGateway(routeProtocol, baseURL string) string {
	switch routeProtocol {
	case "responses":
		return "openai-responses"
	case "messages":
		return "anthropic"
	case "google":
		return "google"
	case domain.EmbeddingProtocol:
		return "ark-embedding"
	case "chat":
		if u, err := url.Parse(baseURL); err == nil && strings.EqualFold(u.Hostname(), "api.openai.com") {
			return "openai-chat"
		}
		return "openai-compatible"
	default:
		return "openai-compatible"
	}
}

func mapGatewayGRPCError(err error) error {
	switch {
	case errors.Is(err, domain.ErrInvalid):
		return status.Error(codes.InvalidArgument, err.Error())
	case errors.Is(err, domain.ErrForbidden):
		return status.Error(codes.PermissionDenied, err.Error())
	case errors.Is(err, domain.ErrConflict):
		return status.Error(codes.FailedPrecondition, err.Error())
	case errors.Is(err, domain.ErrFunds), errors.Is(err, domain.ErrBudget):
		return status.Error(codes.ResourceExhausted, err.Error())
	case errors.Is(err, domain.ErrUnavailable):
		return status.Error(codes.Unavailable, err.Error())
	case errors.Is(err, domain.ErrUnknown):
		return status.Error(codes.Aborted, err.Error())
	default:
		return status.Error(codes.Internal, err.Error())
	}
}
