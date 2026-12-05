package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// DispatchControlPlane exposes Go-owned model catalog, credential unsealing,
// and wallet freeze/settlement to the standalone Agent AI Runtime Gateway.
type DispatchControlPlane struct {
	runtime   *Runtime
	authorize pg.Authority
}

// DispatchControlPlane returns the gRPC control plane backed by this Runtime.
func (r *Runtime) DispatchControlPlane() agentgrpc.DispatchControlPlane {
	if r == nil {
		return nil
	}
	return &DispatchControlPlane{runtime: r, authorize: Authority}
}

// WithAuthority overrides the live scope/project authorization hook (used in isolated tests).
func (d *DispatchControlPlane) WithAuthority(auth pg.Authority) *DispatchControlPlane {
	d.authorize = auth
	return d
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
	auth := d.authorize
	if auth == nil {
		auth = Authority
	}
	store := pg.New(d.runtime.DB, actor, auth)
	plan, err := store.ResolveAgentDispatchPlan(ctx, pg.AgentDispatchPlanInput{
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
	})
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
		ModelReleaseId: plan.Model.ID.String(),
		FreezeId:       plan.FreezeID.String(),
		Candidates:     candidates,
		DeadlineMs:     plan.DeadlineMS,
	}, nil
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
	var dispatchID uuid.UUID
	if raw := strings.TrimSpace(req.GetDispatchId()); raw != "" {
		dispatchID, _ = uuid.Parse(raw)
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
		DispatchID:        dispatchID,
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

// GetProjectEvidenceIndexContext returns only the live, query-ready project vector space.
func (d *DispatchControlPlane) GetProjectEvidenceIndexContext(ctx context.Context, req *agentpb.ProjectEvidenceIndexContextRequest) (*agentpb.ProjectEvidenceIndexContextResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	if req == nil || req.GetIdentity() == nil {
		return nil, status.Error(codes.InvalidArgument, "missing identity")
	}
	parse := func(raw, field string) (uuid.UUID, error) {
		id, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil || id == uuid.Nil {
			return uuid.Nil, status.Errorf(codes.InvalidArgument, "invalid %s", field)
		}
		return id, nil
	}
	actorID, err := parse(req.GetIdentity().GetActorId(), "actor_id")
	if err != nil {
		return nil, err
	}
	orgID, err := parse(req.GetIdentity().GetOrgId(), "org_id")
	if err != nil {
		return nil, err
	}
	scopeID, err := parse(req.GetIdentity().GetScopeId(), "scope_id")
	if err != nil {
		return nil, err
	}
	projectID, err := parse(req.GetIdentity().GetProjectId(), "project_id")
	if err != nil {
		return nil, err
	}
	actor := identity.Principal{ID: actorID, OrgID: orgID, ScopeID: scopeID}
	out := &agentpb.ProjectEvidenceIndexContextResponse{}
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, projectID, false)
		if err != nil {
			return err
		}
		if access.OwnerScopeID != scopeID {
			return domain.ErrForbidden
		}
		policy, err := evidencepg.ReadPolicy(tx, projectID)
		if err != nil {
			return err
		}
		if policy.ProjectID != projectID || policy.ScopeID != scopeID || policy.OrgID != orgID || !policy.QueryReady() || policy.ActiveReleaseID == nil {
			return nil
		}
		var row struct{ Document []byte }
		result := tx.Raw("SELECT document FROM ai.available_model WHERE id=? AND capability=?", *policy.ActiveReleaseID, domain.EmbeddingCapability).Scan(&row)
		if result.Error != nil {
			return result.Error
		}
		var model domain.Model
		if result.RowsAffected != 1 || json.Unmarshal(row.Document, &model) != nil || model.ID != *policy.ActiveReleaseID || model.Protocol != domain.EmbeddingProtocol || model.Validate() != nil {
			return domain.ErrUnavailable
		}
		out = &agentpb.ProjectEvidenceIndexContextResponse{
			Ready: true, AgentIndexReady: false, Generation: policy.Generation.String(), ModelReleaseId: model.ID.String(),
			ModelKey: model.Name, Profile: policy.ActiveProfile, EmbeddingDimensions: int32(domain.EmbeddingDimensions),
		}
		return nil
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return out, nil
}

// ResolveProjectEvidenceEmbeddingPlan admits one project passage/query against the
// current evidence policy budget before returning any active supplier route.
func (d *DispatchControlPlane) ResolveProjectEvidenceEmbeddingPlan(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil || d.runtime.Keys == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	if req == nil || req.GetIdentity() == nil {
		return nil, status.Error(codes.InvalidArgument, "missing identity")
	}
	parseRequired := func(raw, name string) (uuid.UUID, error) {
		id, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil || id == uuid.Nil {
			return uuid.Nil, status.Errorf(codes.InvalidArgument, "invalid %s", name)
		}
		return id, nil
	}
	actorID, err := parseRequired(req.GetIdentity().GetActorId(), "actor_id")
	if err != nil {
		return nil, err
	}
	orgID, err := parseRequired(req.GetIdentity().GetOrgId(), "org_id")
	if err != nil {
		return nil, err
	}
	scopeID, err := parseRequired(req.GetIdentity().GetScopeId(), "scope_id")
	if err != nil {
		return nil, err
	}
	projectID, err := parseRequired(req.GetIdentity().GetProjectId(), "project_id")
	if err != nil {
		return nil, err
	}
	dispatchID, err := parseRequired(req.GetDispatchId(), "dispatch_id")
	if err != nil {
		return nil, err
	}
	generation, err := parseRequired(req.GetGeneration(), "generation")
	if err != nil {
		return nil, err
	}
	releaseID, err := parseRequired(req.GetModelReleaseId(), "model_release_id")
	if err != nil {
		return nil, err
	}
	purpose := strings.TrimSpace(req.GetPurpose())
	profile := strings.TrimSpace(req.GetProfile())
	text := req.GetText()
	if (purpose != "document" && purpose != "query") || profile != evidencepg.Profile || strings.TrimSpace(text) == "" ||
		strings.TrimSpace(req.GetIdempotencyKey()) == "" || len(req.GetIdempotencyKey()) > 160 {
		return nil, status.Error(codes.InvalidArgument, "invalid project embedding request")
	}

	var source evidence.Reference
	if purpose == "document" {
		raw := req.GetSourceReference()
		if raw == nil || raw.GetKind() == "" || raw.GetPart() < 1 || len(raw.GetVersion()) != 64 {
			return nil, status.Error(codes.InvalidArgument, "document embedding requires a pinned source reference")
		}
		sourceID, parseErr := parseRequired(raw.GetId(), "source_reference.id")
		if parseErr != nil {
			return nil, parseErr
		}
		source = evidence.Reference{Kind: raw.GetKind(), ID: sourceID, Part: int(raw.GetPart()), Version: raw.GetVersion()}
	} else if req.GetSourceReference() != nil {
		return nil, status.Error(codes.InvalidArgument, "query embedding cannot include a document source reference")
	}

	actor := identity.Principal{ID: actorID, OrgID: orgID, ScopeID: scopeID}
	var policy evidencepg.Policy
	var model domain.Model
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		policy, err = evidencepg.ReadPolicy(tx, projectID)
		if err != nil {
			return err
		}
		if policy.ProjectID != projectID || policy.Generation != generation || policy.ScopeID != scopeID || policy.OrgID != orgID || policy.ReleaseID != releaseID {
			return domain.ErrForbidden
		}
		if purpose == "document" {
			if policy.ActorID != actorID {
				return domain.ErrForbidden
			}
			passage, err := evidencepg.ReadEmbeddingPassage(tx, projectID, source)
			if errors.Is(err, evidencepg.ErrStale) {
				return domain.ErrConflict
			}
			if err != nil {
				return err
			}
			if passage.Text != text {
				return domain.ErrConflict
			}
		} else if !policy.QueryReady() || policy.ActiveReleaseID == nil || *policy.ActiveReleaseID != releaseID {
			return domain.ErrForbidden
		}
		var row struct{ Document []byte }
		result := tx.Raw("SELECT document FROM ai.available_model WHERE id=? AND capability=?", releaseID, domain.EmbeddingCapability).Scan(&row)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 || json.Unmarshal(row.Document, &model) != nil || model.ID != releaseID || model.Name != strings.TrimSpace(req.GetModelKey()) || model.Protocol != domain.EmbeddingProtocol || model.Validate() != nil {
			return domain.ErrUnavailable
		}
		return nil
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}

	input := application.EmbeddingInput{
		Model: model.Name, Text: text, Purpose: purpose,
		Generation: generation.String(), Profile: profile,
	}
	if purpose == "document" {
		input.SourceKind, input.SourceID, input.SourcePart, input.SourceVersion = source.Kind, source.ID.String(), source.Part, source.Version
	}
	rawInput, err := json.Marshal(input)
	if err != nil {
		return nil, status.Error(codes.Internal, "project embedding input encoding failed")
	}
	call, err := application.Prepare(model, actorID, scopeID, projectID, policy.BudgetID, strings.TrimSpace(req.GetIdempotencyKey()), domain.EmbeddingOrigin, rawInput)
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	call.ID = dispatchID
	authorize := func(ctx context.Context, tx *gorm.DB, principal identity.Principal, scope, project uuid.UUID, admin bool) error {
		if admin || principal.ID != actorID || principal.OrgID != orgID || principal.ScopeID != scopeID || scope != scopeID || project != projectID {
			return domain.ErrForbidden
		}
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, principal, project, purpose == "document")
		if err != nil {
			return err
		}
		if access.OwnerScopeID != scopeID {
			return domain.ErrForbidden
		}
		live, err := evidencepg.ReadPolicy(tx, projectID)
		if err != nil {
			return err
		}
		if live.Generation != generation || live.BudgetID != policy.BudgetID || live.ReleaseID != releaseID || live.ScopeID != scopeID || live.OrgID != orgID {
			return domain.ErrForbidden
		}
		if purpose == "document" {
			if live.ActorID != actorID {
				return domain.ErrForbidden
			}
			passage, err := evidencepg.ReadEmbeddingPassage(tx, projectID, source)
			if errors.Is(err, evidencepg.ErrStale) {
				return domain.ErrConflict
			}
			if err != nil {
				return err
			}
			if passage.Text != text {
				return domain.ErrConflict
			}
		} else if !live.QueryReady() || live.ActiveReleaseID == nil || *live.ActiveReleaseID != releaseID {
			return domain.ErrForbidden
		}
		return nil
	}
	store := pg.New(d.runtime.DB, actor, authorize).WithRunLimit(func(ctx context.Context, tx *gorm.DB, id uuid.UUID) (int64, error) {
		if id != policy.BudgetID {
			return 0, domain.ErrBudget
		}
		live, err := evidencepg.ReadPolicy(tx, projectID)
		if err != nil {
			return 0, err
		}
		if live.Generation != generation || live.BudgetID != id {
			return 0, domain.ErrBudget
		}
		return live.LimitCredits, nil
	})
	plan, err := store.ResolveAgentDispatchPlan(ctx, pg.AgentDispatchPlanInput{
		Actor: actorID, Scope: scopeID, Project: projectID, Run: policy.BudgetID, DispatchID: dispatchID,
		IdempotencyKey: call.Key, InputHash: call.Hash, ModelKey: model.Name, Capability: "embedding", PreparedCall: &call,
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}

	candidates := make([]*agentpb.GatewayCandidateChannel, 0, len(plan.Candidates))
	for _, candidate := range plan.Candidates {
		apiKey, openErr := unsealRouteAPIKey(d.runtime.Keys, candidate.Route)
		if openErr != nil {
			continue
		}
		candidates = append(candidates, buildGatewayCandidateProto(candidate.Route, apiKey, candidate.Concurrency, candidate.RequestsPerMin, false))
	}
	if len(candidates) == 0 {
		return nil, status.Error(codes.Unavailable, "no decryptable active embedding channels available")
	}
	return &agentpb.ResolveDispatchPlanResponse{
		ModelReleaseId:       plan.Model.ID.String(),
		FreezeId:             plan.FreezeID.String(),
		Candidates:           candidates,
		DeadlineMs:           plan.DeadlineMS,
		EmbeddingDimensions:  int32(domain.EmbeddingDimensions),
		MaxInputTokens:       plan.Model.MaxInput,
		EmbeddingInstruction: projectEvidenceEmbeddingInstruction(purpose),
	}, nil
}

// SettleProjectEvidenceEmbedding verifies the frozen request's actor/project/origin
// before applying the same idempotent Go receipt and reconciliation state machine.
func (d *DispatchControlPlane) SettleProjectEvidenceEmbedding(ctx context.Context, req *agentpb.ProjectEvidenceEmbeddingSettleRequest) (*agentpb.SettleDispatchResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, status.Error(codes.Unavailable, "gateway control plane unavailable")
	}
	if req == nil || req.GetIdentity() == nil {
		return nil, status.Error(codes.InvalidArgument, "missing identity")
	}
	parse := func(raw, name string, required bool) (uuid.UUID, error) {
		if strings.TrimSpace(raw) == "" && !required {
			return uuid.Nil, nil
		}
		id, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil || required && id == uuid.Nil {
			return uuid.Nil, status.Errorf(codes.InvalidArgument, "invalid %s", name)
		}
		return id, nil
	}
	actorID, err := parse(req.GetIdentity().GetActorId(), "actor_id", true)
	if err != nil {
		return nil, err
	}
	scopeID, err := parse(req.GetIdentity().GetScopeId(), "scope_id", true)
	if err != nil {
		return nil, err
	}
	projectID, err := parse(req.GetIdentity().GetProjectId(), "project_id", true)
	if err != nil {
		return nil, err
	}
	freezeID, err := parse(req.GetFreezeId(), "freeze_id", true)
	if err != nil {
		return nil, err
	}
	dispatchID, err := parse(req.GetDispatchId(), "dispatch_id", false)
	if err != nil {
		return nil, err
	}
	attemptID, err := parse(req.GetAttemptId(), "attempt_id", false)
	if err != nil {
		return nil, err
	}
	channelID, err := parse(req.GetChannelId(), "channel_id", false)
	if err != nil {
		return nil, err
	}
	var usage domain.Usage
	usageSource := "missing"
	if value := req.GetUsage(); value != nil {
		usage = domain.Usage{Input: value.GetInputTokens(), CacheRead: value.GetCachedInputTokens(), CacheWrite: value.GetCacheWriteTokens(), Output: value.GetOutputTokens(), Reasoning: value.GetReasoningTokens()}
		if source := strings.TrimSpace(value.GetSource()); source != "" {
			usageSource = source
		}
	}
	store := pg.New(d.runtime.DB, identity.Principal{}, nil)
	result, err := store.SettleAgentDispatch(ctx, pg.AgentDispatchSettleInput{
		Scope: scopeID, Actor: actorID, Project: projectID, Origin: domain.EmbeddingOrigin,
		DispatchID: dispatchID, AttemptID: attemptID, FreezeID: freezeID, ChannelID: channelID,
		ProviderRequestID: strings.TrimSpace(req.GetProviderRequestId()), Status: strings.TrimSpace(req.GetStatus()),
		FinishReason: strings.TrimSpace(req.GetFinishReason()), ErrorCode: strings.TrimSpace(req.GetErrorCode()),
		UsageSource: usageSource, Usage: usage, RawUsageJSON: req.GetRawUsageJson(),
	})
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	return &agentpb.SettleDispatchResponse{SettlementStatus: result.SettlementStatus, ReceiptId: result.ReceiptID.String()}, nil
}

func projectEvidenceEmbeddingInstruction(purpose string) string {
	if purpose == "query" {
		return "Target_modality: text.\nInstruction:为这个句子生成表示以用于检索相关创作资料\nQuery:"
	}
	return "Instruction:Compress the text into one word.\nQuery:"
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
	return &agentpb.GatewayCandidateChannel{
		ChannelId:           route.ID.String(),
		ProviderId:          route.Supplier.String(),
		Protocol:            mapRouteProtocolToGateway(route.Protocol, route.BaseURL),
		BaseUrl:             route.BaseURL,
		UpstreamModelId:     route.UpstreamModel,
		ApiKey:              apiKey,
		CredentialVersion:   fmt.Sprintf("%s:%s", route.Credential.String(), route.KeyID),
		PricingVersionId:    fmt.Sprintf("%s:v%d", route.ID.String(), route.PurchaseVersion),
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
