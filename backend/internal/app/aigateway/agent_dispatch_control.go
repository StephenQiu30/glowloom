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
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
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
		{identityWire.GetActorID(), &actor.ID}, {identityWire.GetOrgID(), &actor.OrgID}, {identityWire.GetScopeID(), &actor.ScopeID},
		{identityWire.GetProjectID(), &projectID}, {run, &runID}, {dispatch, &dispatchID},
	} {
		parsed, err := uuid.Parse(part.raw)
		if err != nil || parsed == uuid.Nil {
			return actor, projectID, runID, dispatchID, fmt.Errorf("%w: invalid dispatch identity", domain.ErrInvalid)
		}
		*part.id = parsed
	}
	return actor, projectID, runID, dispatchID, nil
}

type dispatchAuthorization struct {
	store     *pg.Store
	selection []byte
}

func authorizeRun(ctx context.Context, tx *gorm.DB, actor identity.Principal, project, runID uuid.UUID) (dispatchAuthorization, error) {
	var run struct {
		Scope          []byte
		ModelSelection []byte
	}
	q := tx.Table("agent_business.run_authorization").
		Select("scope, model_selection").
		Where("root_run_id = ? AND NOT barrier AND NOT terminal", runID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&run)
	if q.Error != nil {
		return dispatchAuthorization{}, q.Error
	}
	var scope agentdomain.Scope
	if q.RowsAffected != 1 || json.Unmarshal(run.Scope, &scope) != nil ||
		scope.ActorID != actor.ID || scope.OrgID != actor.OrgID || scope.ScopeID != actor.ScopeID || scope.ProjectID != project {
		return dispatchAuthorization{}, domain.ErrForbidden
	}
	access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, project, true)
	if err != nil || access.OwnerScopeID != actor.ScopeID || access.OrgID != actor.OrgID {
		return dispatchAuthorization{}, domain.ErrForbidden
	}
	if err := agentpg.ValidatePinnedSkills(tx, runID, scope); err != nil {
		return dispatchAuthorization{}, domain.ErrForbidden
	}

	authorized := func(_ context.Context, _ *gorm.DB, caller identity.Principal, scopeID, projectID uuid.UUID, admin bool) error {
		if admin || caller.ID != scope.ActorID || scopeID != scope.ScopeID || projectID != scope.ProjectID {
			return domain.ErrForbidden
		}
		return nil
	}

	return dispatchAuthorization{pg.New(tx, actor, authorized).WithRunLimit(ApprovedRunLimit), run.ModelSelection}, nil
}

// ResolveDispatchPlan v2 returns only the approved routing options. A key
// can be opened only by the attempt authorization transaction.
func (d *DispatchControlPlane) ResolveDispatchPlan(ctx context.Context, req *contract.ResolveDispatchPlanRequest) (*contract.ResolveDispatchPlanResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil {
		return nil, domain.ErrUnavailable
	}
	actor, projectID, runID, dispatchID, err := dispatchIdentity(req.GetIdentity(), req.GetRunID(), req.GetDispatchID())
	if err != nil {
		return nil, err
	}
	if req.GetInputBytes() <= 0 || req.UsesTools == nil || req.Stream == nil || req.HasMedia == nil {
		return nil, fmt.Errorf("%w: missing dispatch input bounds", domain.ErrInvalid)
	}
	input := pg.AgentDispatchPlanInput{
		ProtocolVersion: req.ProtocolVersion,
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

		authorization, err := authorizeRun(ctx, tx, actor, projectID, runID)
		if err != nil {
			return err
		}
		var selection struct {
			ModelKey  string    `json:"model_key"`
			ReleaseID uuid.UUID `json:"release_id"`
			MaxTokens int64     `json:"max_tokens"`
		}
		if json.Unmarshal(authorization.selection, &selection) != nil || selection.ModelKey != input.ModelKey || selection.MaxTokens <= 0 {
			return domain.ErrForbidden
		}
		input.ModelRelease = selection.ReleaseID
		if input.MaxOutputTokens <= 0 || input.MaxOutputTokens > selection.MaxTokens {
			input.MaxOutputTokens = selection.MaxTokens
		}
		store := authorization.store
		plan, err := store.ResolveAgentDispatchPlan(ctx, input)
		if err != nil {
			return err
		}
		provider, ok := d.runtime.Provider.(*AgentGatewayProvider)
		if !ok || provider == nil || len(plan.Candidates) == 0 {
			return domain.ErrUnavailable
		}
		candidates := make([]*contract.GatewayCandidateChannel, 0, len(plan.Candidates))
		for _, candidate := range plan.Candidates {
			if plan.SnapshotHash != "" {
				candidates = append(candidates, wireGatewayMember(plan.Model, candidate))
				continue
			}
			if len(plan.Candidates) != 1 || req.ProtocolVersion == 2 {
				return domain.ErrUnavailable
			}
			key, err := provider.apiKey(application.Dispatch{Call: domain.Call{Model: plan.Model}, Route: candidate.Route})
			if err != nil {
				return domain.ErrUnavailable
			}
			candidates = append(candidates, textCandidate(plan.Model, candidate.Route, candidate.Attempt, key))
		}
		out = &contract.ResolveDispatchPlanResponse{
			ModelReleaseID:  plan.Model.VersionID().String(),
			FreezeID:        plan.FreezeID.String(),
			DeadlineMs:      plan.DeadlineMS,
			MaxInputTokens:  plan.Model.MaxInput,
			MaxOutputTokens: plan.MaxOutputTokens,
			Candidates:      candidates, SnapshotHash: plan.SnapshotHash, Strategy: plan.Strategy, MaxAttempts: plan.MaxAttempts,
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
	freezeID, err := uuid.Parse(strings.TrimSpace(req.GetFreezeID()))
	if err != nil || freezeID == uuid.Nil {
		return nil, fmt.Errorf("%w: invalid freeze_id", domain.ErrInvalid)
	}
	actor, project, run, dispatch, err := dispatchIdentity(req.GetIdentity(), req.GetRunID(), req.GetDispatchID())
	if err != nil {
		return nil, err
	}
	if dispatch != freezeID {
		return nil, fmt.Errorf("%w: dispatch and hold do not match", domain.ErrForbidden)
	}
	var attemptID, channelID uuid.UUID
	if req.GetStatus() != "failed_pre_send" || (req.GetErrorCode() != "no_healthy_channel" && req.GetErrorCode() != pg.VerifyGrantRelease) {
		attemptID, err = uuid.Parse(req.GetAttemptID())
		if err != nil || attemptID == uuid.Nil {
			return nil, fmt.Errorf("%w: invalid attempt_id", domain.ErrInvalid)
		}
		channelID, err = uuid.Parse(req.GetChannelID())
		if err != nil || channelID == uuid.Nil || req.GetCredentialVersion() == "" || req.GetPurchaseRevision() == "" {
			return nil, fmt.Errorf("%w: missing route identity", domain.ErrInvalid)
		}
	} else if req.GetAttemptID() != "" || req.GetChannelID() != "" || req.RouteID != "" || req.GetCredentialVersion() != "" || req.PurchaseVersionID != "" || req.GetPurchaseRevision() != "" && req.GetPurchaseRevision() != "0" {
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
		PurchaseVersionID: req.PurchaseVersionID,
		Actor:             actor.ID, Scope: actor.ScopeID, Project: project, Run: run, DispatchID: dispatch,
		CredentialVersion: req.GetCredentialVersion(), PurchaseRevision: req.GetPurchaseRevision(), TotalTokens: req.GetUsage().GetTotalTokens(),
		RouteID: req.RouteID, AttemptID: attemptID,
		FreezeID:          freezeID,
		ChannelID:         channelID,
		ProviderRequestID: strings.TrimSpace(req.GetProviderRequestID()),
		Status:            strings.TrimSpace(req.GetStatus()),
		FinishReason:      strings.TrimSpace(req.GetFinishReason()),
		ErrorCode:         strings.TrimSpace(req.GetErrorCode()),
		UsageSource:       usageSource,
		Usage:             usage,
		RawUsageJSON:      req.GetRawUsageJSON(),
	})
	if err != nil {
		return nil, err
	}
	return &contract.SettleDispatchResponse{
		SettlementStatus: res.SettlementStatus,
		ReceiptID:        res.ReceiptID.String(),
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
		c.AuthorizedAttemptID = &attemptStr
	}
	return c
}

func buildGatewayCandidateProto(route domain.Route, apiKey string, concurrency, rpm int32, supportsStreaming bool) *contract.GatewayCandidateChannel {
	return &contract.GatewayCandidateChannel{
		ChannelID:           route.ID.String(),
		RouteID:             route.ID.String(),
		CredentialID:        route.Credential.String(),
		ProviderID:          route.Supplier.String(),
		Protocol:            mapRouteProtocolToGateway(route.Protocol, route.BaseURL),
		BaseURL:             route.BaseURL,
		UpstreamModelID:     route.UpstreamModel,
		APIKey:              apiKey,
		CredentialVersion:   fmt.Sprintf("%s:%s", route.Credential.String(), route.KeyID),
		PurchaseRevision:    strconv.FormatInt(route.PurchaseVersion, 10),
		Priority:            int32(route.Priority),
		Weight:              100,
		QuotaGroupID:        route.Group,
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

// AuthorizeAttempt checks live permission and the immutable plan under the
// same lock. No supplier call is performed inside the transaction.
func (d *DispatchControlPlane) AuthorizeAttempt(ctx context.Context, req *contract.AuthorizeAttemptRequest) (*contract.AuthorizeAttemptResponse, error) {
	if d == nil || d.runtime == nil || d.runtime.DB == nil || req == nil {
		return nil, domain.ErrUnavailable
	}
	var actor identity.Principal
	var project, run, dispatch uuid.UUID
	var err error
	if req.IntegrationID != "" {
		if req.RunID != "" || req.Identity == nil {
			return nil, domain.ErrInvalid
		}
		if run, err = uuid.Parse(req.IntegrationID); err != nil || run == uuid.Nil {
			return nil, domain.ErrInvalid
		}
		if dispatch, err = uuid.Parse(req.DispatchID); err != nil || dispatch == uuid.Nil {
			return nil, domain.ErrInvalid
		}
	} else {
		actor, project, run, dispatch, err = dispatchIdentity(req.Identity, req.RunID, req.DispatchID)
		if err != nil {
			return nil, err
		}
	}
	provider, ok := d.runtime.Provider.(*AgentGatewayProvider)
	if !ok || provider == nil {
		return nil, domain.ErrUnavailable
	}
	in := pg.AttemptApproval{RequestID: dispatch, Scope: actor.ScopeID, Project: project, Run: run, Number: req.AttemptNo, SnapshotHash: req.SnapshotHash, PreviousReason: req.PreviousReason}
	if in.MemberReleaseID, err = uuid.Parse(req.MemberReleaseID); err != nil {
		return nil, domain.ErrInvalid
	}
	if in.LeaseID, err = uuid.Parse(req.LeaseID); err != nil {
		return nil, domain.ErrInvalid
	}
	if req.PreviousAttemptID != "" {
		if in.PreviousAttemptID, err = uuid.Parse(req.PreviousAttemptID); err != nil || in.PreviousAttemptID == uuid.Nil {
			return nil, domain.ErrInvalid
		}
	}
	var out *contract.AuthorizeAttemptResponse
	err = d.runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var store *pg.Store
		if req.IntegrationID != "" {
			grant, projectID, err := pg.SDKApproval(ctx, tx, dispatch, run)
			if err != nil {
				return err
			}
			expectedProject := ""
			if projectID != uuid.Nil {
				expectedProject = projectID.String()
			}
			if req.Identity.GetScopeID() != grant.Scope.String() || req.Identity.GetOrgID() != grant.Actor.OrgID.String() || req.Identity.GetActorID() != grant.Actor.ID.String() || req.Identity.GetProjectID() != expectedProject {
				return domain.ErrForbidden
			}
			in.Scope, in.Project = grant.Scope, projectID
			store = pg.New(tx, grant.Actor, Authority).WithGrant(run).WithApprovedSDK()
		} else {
			authorization, err := authorizeRun(ctx, tx, actor, project, run)
			if err != nil {
				return err
			}
			store = authorization.store
		}
		candidate, err := store.ApproveGatewayAttempt(ctx, in)
		if err != nil {
			return err
		}
		key, err := ChannelAPIKey(provider.channelKeys, candidate.Route)
		if err != nil {
			return domain.ErrUnavailable
		}
		out = &contract.AuthorizeAttemptResponse{AttemptID: candidate.Attempt.String(), MemberReleaseID: candidate.MemberReleaseID.String(), CredentialVersion: candidate.Route.Credential.String() + ":" + candidate.MemberReleaseID.String(), APIKey: key, ValidForMS: candidate.ValidForMS}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
