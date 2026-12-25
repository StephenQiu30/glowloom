package aigateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	gwcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// DispatchControlPlane exposes Go-owned model catalog, credential unsealing,
// and wallet freeze/settlement to the standalone Agent AI Runtime Gateway over HTTP.
type DispatchControlPlane struct {
	runtime *Runtime
}

// DispatchControlPlane returns the HTTP control plane backed by this Runtime.
func (r *Runtime) DispatchControlPlane() agenthttp.DispatchControlPlane {
	if r == nil {
		return nil
	}
	return &DispatchControlPlane{runtime: r}
}

// dispatchIdentity binds both admission and late reporting to the same run.
func dispatchIdentity(identityWire *contract.Identity, run, dispatch string) (identity.Principal, uuid.UUID, uuid.UUID, uuid.UUID, error) {
	var actor identity.Principal
	var projectID, runID, dispatchID uuid.UUID
	for _, part := range []struct {
		raw string
		id  *uuid.UUID
	}{
		{identityWire.GetActorId(), &actor.ID}, {identityWire.GetOrgId(), &actor.OrgID}, {identityWire.GetScopeId(), &actor.ScopeID},
		{identityWire.GetProjectId(), &projectID}, {run, &runID}, {dispatch, &dispatchID},
	} {
		parsed, err := uuid.Parse(part.raw)
		if err != nil || parsed == uuid.Nil {
			return actor, projectID, runID, dispatchID, fmt.Errorf("%w: invalid dispatch identity", domain.ErrInvalid)
		}
		*part.id = parsed
	}
	return actor, projectID, runID, dispatchID, nil
}

// ResolveDispatchPlan opens approved keys before committing the hold.
// Opening a local sealed credential cannot send a supplier request.
func (d *DispatchControlPlane) ResolveDispatchPlan(ctx context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, domain.ErrUnavailable
	}
	actor, projectID, runID, dispatchID, err := dispatchIdentity(req.GetIdentity(), req.GetRunId(), req.GetDispatchId())
	if err != nil {
		return nil, err
	}
	if req.GetInputBytes() <= 0 || req.UsesTools == nil || req.Stream == nil || req.HasMedia == nil {
		return nil, fmt.Errorf("%w: missing dispatch input bounds", domain.ErrInvalid)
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
	var out *contract.ResolveDispatchPlanResponse
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if input.Run == uuid.Nil || input.Project == uuid.Nil || (input.Capability != "" && input.Capability != "text") {
			return domain.ErrForbidden
		}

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
			return nil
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
		candidates := []*contract.GatewayCandidateChannel{wire}
		if d.runtime.Channels != nil {
			candidates = appendUnifiedPoolCandidates(ctx, d.runtime.Channels, input.ModelKey, plan.Model, route, candidate.Attempt, candidates)
		}
		out = &contract.ResolveDispatchPlanResponse{
			ModelReleaseId:  plan.Model.VersionID().String(),
			FreezeId:        plan.FreezeID.String(),
			DeadlineMs:      plan.DeadlineMS,
			MaxInputTokens:  plan.Model.MaxInput,
			MaxOutputTokens: plan.MaxOutputTokens,
			Candidates:      candidates,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// SettleDispatch performs idempotent credit settlement, release, or reconciliation marking.
func (d *DispatchControlPlane) SettleDispatch(ctx context.Context, req *contract.SettleDispatchRequest) (*contract.SettleDispatchResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, domain.ErrUnavailable
	}
	freezeID, err := uuid.Parse(strings.TrimSpace(req.GetFreezeId()))
	if err != nil || freezeID == uuid.Nil {
		return nil, fmt.Errorf("%w: invalid freeze_id", domain.ErrInvalid)
	}
	actor, project, run, dispatch, err := dispatchIdentity(req.GetIdentity(), req.GetRunId(), req.GetDispatchId())
	if err != nil {
		return nil, err
	}
	if dispatch != freezeID {
		return nil, fmt.Errorf("%w: dispatch and hold do not match", domain.ErrForbidden)
	}
	var attemptID, channelID uuid.UUID
	if req.GetStatus() != "failed_pre_send" || req.GetErrorCode() != "no_healthy_channel" {
		attemptID, err = uuid.Parse(req.GetAttemptId())
		if err != nil || attemptID == uuid.Nil {
			return nil, fmt.Errorf("%w: invalid attempt_id", domain.ErrInvalid)
		}
		channelID, err = uuid.Parse(req.GetChannelId())
		if err != nil || channelID == uuid.Nil || req.GetCredentialVersion() == "" || req.GetPurchaseRevision() == "" {
			return nil, fmt.Errorf("%w: missing route identity", domain.ErrInvalid)
		}
	} else if req.GetAttemptId() != "" || req.GetChannelId() != "" || req.GetCredentialVersion() != "" {
		return nil, fmt.Errorf("%w: invalid unrouted evidence", domain.ErrInvalid)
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
		return nil, err
	}
	return &contract.SettleDispatchResponse{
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

func textCandidate(model domain.Model, route domain.Route, attempt uuid.UUID, key string) *contract.GatewayCandidateChannel {
	c := buildGatewayCandidateProto(route, key, route.MaxConcurrency, route.RPMLimit, model.Stream)
	if model.Release != nil {
		driver := model.Release.Driver
		attemptStr := attempt.String()
		c.TextDriver = &driver
		c.AuthorizedAttemptId = &attemptStr
	}
	return c
}

func buildGatewayCandidateProto(route domain.Route, apiKey string, concurrency, rpm int32, supportsStreaming bool) *contract.GatewayCandidateChannel {
	var pinned *string
	if tariff := route.Purchase.TextTariff; tariff != nil && tariff.VercelProvider != "" {
		pinned = &tariff.VercelProvider
	}
	return &contract.GatewayCandidateChannel{
		UpstreamProvider:    pinned,
		ChannelId:           route.ID.String(),
		RouteId:             route.ID.String(),
		CredentialId:        route.Credential.String(),
		ProviderId:          route.Supplier.String(),
		Protocol:            mapRouteProtocolToGateway(route.Protocol, route.BaseURL),
		BaseUrl:             route.BaseURL,
		UpstreamModelId:     route.UpstreamModel,
		ApiKey:              apiKey,
		CredentialVersion:   fmt.Sprintf("%s:%s", route.Credential.String(), route.KeyID),
		PurchaseRevision:    strconv.FormatInt(route.PurchaseVersion, 10),
		Priority:            int32(route.Priority),
		Weight:              100,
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

// appendUnifiedPoolCandidates appends sibling active credentials on the same approved route
// (and backup routes whose purchase revision matches) so multi-key pools failover cleanly
// without violating Go's approved settlement contract.
func appendUnifiedPoolCandidates(
	ctx context.Context,
	store *gwcatalog.Store,
	modelCode string,
	model domain.Model,
	primaryRoute domain.Route,
	attempt uuid.UUID,
	existing []*contract.GatewayCandidateChannel,
) []*contract.GatewayCandidateChannel {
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
		// Only expand sibling credentials on the approved primary route so pricing & release terms remain identical.
		if cand.Route.ID != primaryRoute.ID {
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
			quotaGroup = cand.Credential.ID.String()
		}
		weight := int32(cand.Route.Weight * cand.Credential.Weight)
		if weight <= 0 {
			weight = 100
		}
		entry := &contract.GatewayCandidateChannel{
			ChannelId:           cand.Route.ID.String(),
			RouteId:             cand.Route.ID.String(),
			CredentialId:        cand.Credential.ID.String(),
			ProviderId:          primaryRoute.Supplier.String(),
			Protocol:            proto,
			BaseUrl:             cand.Route.ChannelBaseURL,
			UpstreamModelId:     cand.Route.UpstreamModelID,
			ApiKey:              secret.APIKey,
			CredentialVersion:   credVer,
			PurchaseRevision:    strconv.FormatInt(primaryRoute.PurchaseVersion, 10),
			Priority:            int32(cand.Route.Priority),
			Weight:              weight,
			QuotaGroupId:        quotaGroup,
			MaxConcurrency:      int32(cand.Credential.MaxConcurrency),
			RpmLimit:            int32(cand.Credential.RPMLimit),
			AllowPrivateNetwork: false,
			SupportsStreaming:   model.Stream,
		}
		if model.Release != nil {
			driver := model.Release.Driver
			attemptStr := attempt.String()
			entry.TextDriver = &driver
			entry.AuthorizedAttemptId = &attemptStr
		}
		out = append(out, entry)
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
