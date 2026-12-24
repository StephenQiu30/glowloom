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
	"gorm.io/gorm/clause"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	gwcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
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

// dispatchIdentity binds both admission and late reporting to the same run.
func dispatchIdentity(identityPB *agentpb.Identity, run, dispatch string) (identity.Principal, uuid.UUID, uuid.UUID, uuid.UUID, error) {
	var actor identity.Principal
	var projectID, runID, dispatchID uuid.UUID
	for _, part := range []struct {
		raw string
		id  *uuid.UUID
	}{
		{identityPB.GetActorId(), &actor.ID}, {identityPB.GetOrgId(), &actor.OrgID}, {identityPB.GetScopeId(), &actor.ScopeID},
		{identityPB.GetProjectId(), &projectID}, {run, &runID}, {dispatch, &dispatchID},
	} {
		parsed, err := uuid.Parse(part.raw)
		if err != nil || parsed == uuid.Nil {
			return actor, projectID, runID, dispatchID, status.Error(codes.InvalidArgument, "invalid dispatch identity")
		}
		*part.id = parsed
	}
	return actor, projectID, runID, dispatchID, nil
}

// ResolveDispatchPlan opens only the approved key before committing the hold.
// Opening a local sealed credential cannot send a supplier request.
func (d *DispatchControlPlane) ResolveDispatchPlan(ctx context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	actor, projectID, runID, dispatchID, err := dispatchIdentity(req.GetIdentity(), req.GetRunId(), req.GetDispatchId())
	if err != nil {
		return nil, err
	}
	if req.GetInputBytes() <= 0 || req.UsesTools == nil || req.Stream == nil || req.HasMedia == nil {
		return nil, status.Error(codes.InvalidArgument, "missing dispatch input bounds")
	}
	input := pg.AgentDispatchPlanInput{
		Actor:           actor.ID,
		Scope:           actor.ScopeID,
		Project:         projectID,
		Run:             runID,
		DispatchID:      dispatchID,
		IdempotencyKey:  strings.TrimSpace(req.GetIdempotencyKey()),
		InputHash:       strings.TrimSpace(req.GetInputHash()),
		ModelKey:        strings.TrimSpace(req.GetModelKey()),
		Capability:      strings.TrimSpace(req.GetCapability()),
		MaxOutputTokens: req.GetMaxOutputTokens(),
		InputBytes:      req.GetInputBytes(), Stream: req.GetStream(), Tools: req.GetUsesTools(), HasMedia: req.GetHasMedia(),
	}
	var out *agentpb.ResolveDispatchPlanResponse
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// This Agent-to-Go RPC carries a durable run identity. Its service token is
		// authenticated by the gRPC server; there is no end-user HTTP session here.
		if input.Run == uuid.Nil || input.Project == uuid.Nil || (input.Capability != "" && input.Capability != "text") {
			return domain.ErrForbidden
		}

		// Match the control path: lock run authorization before project and identity rows.
		var run struct {
			Scope          []byte
			ModelSelection []byte
		}
		q := tx.Table("agent_business.run_authorization").
			Select("scope, model_selection").
			Where("root_run_id = ? AND NOT barrier AND NOT terminal", input.Run).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&run)
		if q.Error != nil {
			return q.Error
		}
		var scope agentdomain.Scope
		if q.RowsAffected != 1 || json.Unmarshal(run.Scope, &scope) != nil ||
			scope.ActorID != actor.ID || scope.OrgID != actor.OrgID || scope.ScopeID != input.Scope || scope.ProjectID != input.Project {
			return domain.ErrForbidden
		}
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, input.Project, true)
		if err != nil || access.OwnerScopeID != input.Scope || access.OrgID != actor.OrgID {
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
		plan, err := store.ResolveAgentDispatchPlan(ctx, input)
		if err != nil {
			return err
		}
		provider, ok := d.runtime.Provider.(*AgentGatewayProvider)
		if !ok || provider == nil || len(plan.Candidates) != 1 {
			return domain.ErrUnavailable
		}
		candidate := plan.Candidates[0]
		route := candidate.Route
		key, err := provider.apiKey(application.Dispatch{Call: domain.Call{Model: plan.Model}, Route: route})
		if err != nil {
			return domain.ErrUnavailable
		}
		wire := textCandidate(plan.Model, route, candidate.Attempt, key)
		candidates := []*agentpb.GatewayCandidateChannel{wire}
		if d.runtime.Channels != nil {
			candidates = appendUnifiedPoolCandidates(ctx, d.runtime.Channels, input.ModelKey, plan.Model.Stream, candidate.Attempt, candidates)
		}
		out = &agentpb.ResolveDispatchPlanResponse{ModelReleaseId: plan.Model.VersionID().String(),
			FreezeId: plan.FreezeID.String(), DeadlineMs: plan.DeadlineMS,
			MaxInputTokens: plan.Model.MaxInput, MaxOutputTokens: plan.MaxOutputTokens, Candidates: candidates}
		return nil
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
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
	actor, project, run, dispatch, err := dispatchIdentity(req.GetIdentity(), req.GetRunId(), req.GetDispatchId())
	if err != nil {
		return nil, err
	}
	if dispatch != freezeID {
		return nil, status.Error(codes.PermissionDenied, "dispatch and hold do not match")
	}
	var attemptID, channelID uuid.UUID
	if req.GetStatus() != "failed_pre_send" || req.GetErrorCode() != "no_healthy_channel" {
		attemptID, err = uuid.Parse(req.GetAttemptId())
		if err != nil || attemptID == uuid.Nil {
			return nil, status.Error(codes.InvalidArgument, "invalid attempt_id")
		}
		channelID, err = uuid.Parse(req.GetChannelId())
		if err != nil || channelID == uuid.Nil || req.GetCredentialVersion() == "" || req.GetPurchaseRevision() == "" {
			return nil, status.Error(codes.InvalidArgument, "missing route identity")
		}
	} else if req.GetAttemptId() != "" || req.GetChannelId() != "" || req.GetCredentialVersion() != "" {
		return nil, status.Error(codes.InvalidArgument, "invalid unrouted evidence")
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

	store := pg.New(d.runtime.DB, actor, nil).WithHeatmapInvalidator(d.runtime.HeatmapCache)
	res, err := store.SettleAgentDispatch(ctx, pg.AgentDispatchSettleInput{
		Actor: actor.ID, Scope: actor.ScopeID, Project: project, Run: run, DispatchID: dispatch,
		CredentialVersion: req.GetCredentialVersion(), PurchaseRevision: req.GetPurchaseRevision(), TotalTokens: req.GetUsage().GetTotalTokens(),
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

func textCandidate(model domain.Model, route domain.Route, attempt uuid.UUID, key string) *agentpb.GatewayCandidateChannel {
	c := buildGatewayCandidateProto(route, key, route.MaxConcurrency, route.RPMLimit, model.Stream)
	if model.Release != nil {
		c.TextDriver = &model.Release.Driver
		c.AuthorizedAttemptId = new(attempt.String())
	}
	return c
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

func appendUnifiedPoolCandidates(
	ctx context.Context,
	store *gwcatalog.Store,
	modelCode string,
	supportsStreaming bool,
	attemptID uuid.UUID,
	existing []*agentpb.GatewayCandidateChannel,
) []*agentpb.GatewayCandidateChannel {
	_, pool, err := store.LoadModelCandidates(ctx, modelCode)
	if err != nil || len(pool) == 0 {
		return existing
	}
	seen := make(map[string]struct{}, len(existing))
	for _, c := range existing {
		seen[c.GetChannelId()+":"+c.GetCredentialVersion()] = struct{}{}
	}
	out := existing
	for _, cand := range pool {
		if !cand.Route.Enabled || !cand.Route.ChannelEnabled || cand.Credential.State != gwmodel.CredentialActive {
			continue
		}
		credVer := fmt.Sprintf("%s:%s", cand.Credential.ID.String(), cand.Credential.KeyID)
		dedupKey := cand.Route.ID.String() + ":" + credVer
		if _, ok := seen[dedupKey]; ok {
			continue
		}
		secret, err := store.UnsealCredential(cand.Credential)
		if err != nil || strings.TrimSpace(secret.APIKey) == "" {
			continue
		}
		seen[dedupKey] = struct{}{}
		proto := mapUnifiedProtocolToGateway(cand.Route.Protocol, cand.Route.ChannelBaseURL)
		quotaGroup := strings.TrimSpace(cand.Credential.QuotaGroup)
		if quotaGroup == "" {
			quotaGroup = cand.Route.ChannelID.String()
		}
		out = append(out, &agentpb.GatewayCandidateChannel{
			ChannelId:           cand.Route.ID.String(),
			ProviderId:          cand.Route.ChannelPresetID,
			Protocol:            proto,
			BaseUrl:             cand.Route.ChannelBaseURL,
			UpstreamModelId:     cand.Route.UpstreamModelID,
			ApiKey:              secret.APIKey,
			CredentialVersion:   credVer,
			PurchaseRevision:    "1",
			Priority:            int32(cand.Route.Priority),
			QuotaGroupId:        quotaGroup,
			MaxConcurrency:      int32(cand.Credential.MaxConcurrency),
			RpmLimit:            int32(cand.Credential.RPMLimit),
			AllowPrivateNetwork: false,
			SupportsStreaming:   supportsStreaming,
		})
	}
	return out
}

func mapUnifiedProtocolToGateway(p gwmodel.Protocol, baseURL string) string {
	switch p {
	case gwmodel.ProtocolOpenAIResponses:
		return "openai-responses"
	case gwmodel.ProtocolAnthropic:
		return "anthropic"
	case gwmodel.ProtocolGemini:
		return "google"
	case gwmodel.ProtocolArkEmbedding, gwmodel.ProtocolOpenAIEmbedding:
		return "ark-embedding"
	default:
		if u, err := url.Parse(baseURL); err == nil && strings.EqualFold(u.Hostname(), "api.openai.com") {
			return "openai-chat"
		}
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
