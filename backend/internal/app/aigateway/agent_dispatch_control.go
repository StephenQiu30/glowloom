package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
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
	return &DispatchControlPlane{runtime: r}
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
	if d.authorize != nil {
		return pg.New(d.runtime.DB, actor, d.authorize).ResolveAgentDispatchPlan(ctx, input)
	}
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
			AgentIndexReady: true, Generation: policy.Generation.String(), ModelReleaseId: model.ID.String(),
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
	var job taskruntime.Job
	if purpose == "document" {
		lease, leaseGeneration, err := indexLease(req.GetIndexLease())
		if err != nil || leaseGeneration != generation {
			return nil, status.Error(codes.InvalidArgument, "document embedding requires a matching index lease")
		}
		job = lease
		raw := req.GetSourceReference()
		if raw == nil || raw.GetKind() == "" || raw.GetPart() < 1 || len(raw.GetVersion()) != 64 {
			return nil, status.Error(codes.InvalidArgument, "document embedding requires a pinned source reference")
		}
		sourceID, parseErr := parseRequired(raw.GetId(), "source_reference.id")
		if parseErr != nil {
			return nil, parseErr
		}
		source = evidence.Reference{Kind: raw.GetKind(), ID: sourceID, Part: int(raw.GetPart()), Version: raw.GetVersion()}
	} else if req.GetSourceReference() != nil || req.GetIndexLease() != nil {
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

	input := application.EmbeddingInput{Model: model.Name, Text: text, Purpose: purpose}
	key := strings.TrimSpace(req.GetIdempotencyKey())
	if purpose == "document" {
		key = documentEmbeddingKey(policy, source.Version)
	}
	rawInput, err := json.Marshal(input)
	if err != nil {
		return nil, status.Error(codes.Internal, "project embedding input encoding failed")
	}
	call, err := application.Prepare(model, actorID, scopeID, projectID, policy.BudgetID, key, domain.EmbeddingOrigin, rawInput)
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	call.ID = dispatchID
	authorize := func(ctx context.Context, tx *gorm.DB, principal identity.Principal, scope, project uuid.UUID, admin bool) error {
		if admin || principal.ID != actorID || principal.OrgID != orgID || principal.ScopeID != scopeID || scope != scopeID || project != projectID {
			return domain.ErrForbidden
		}
		if purpose == "document" {
			bound, err := authorizeAgentIndexLease(ctx, tx, job, generation)
			if err != nil || bound.ProjectID != projectID || bound.ActorID != actorID {
				return domain.ErrForbidden
			}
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
			if err := evidencepg.CheckPreparedAgentPassage(tx, live, source, job.Epoch); err != nil {
				if errors.Is(err, evidencepg.ErrStale) {
					return domain.ErrConflict
				}
				return err
			}
		} else if !live.QueryReady() || live.ActiveReleaseID == nil || *live.ActiveReleaseID != releaseID {
			return domain.ErrForbidden
		}
		return nil
	}
	store := pg.New(d.runtime.DB, actor, authorize).WithRunLimit(func(_ context.Context, tx *gorm.DB, id uuid.UUID) (int64, error) {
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
	grant, err := store.Admit(ctx, call)
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	out := &agentpb.ResolveDispatchPlanResponse{
		ModelReleaseId: model.ID.String(), FreezeId: grant.Record.ID.String(), ProjectState: grant.Record.State,
		EmbeddingDimensions: int32(domain.EmbeddingDimensions), MaxInputTokens: model.MaxInput,
		EmbeddingInstruction: projectEvidenceEmbeddingInstruction(purpose),
	}
	if !grant.Send {
		if grant.Record.State == "received" {
			grant.Record, err = store.Settle(ctx, grant.Record.ID)
			if err != nil {
				return nil, mapGatewayGRPCError(err)
			}
			out.ProjectState = grant.Record.State
		}
		if grant.Record.State == "settled" && grant.Record.Receipt != nil {
			out.SettledVector, err = domain.EmbeddingVector(grant.Record.Receipt.Body)
			if err != nil {
				return nil, mapGatewayGRPCError(domain.ErrUnknown)
			}
			out.SettledUsage = &agentpb.GatewayNormalizedUsage{InputTokens: grant.Record.Receipt.Usage.Input, TotalTokens: grant.Record.Receipt.Usage.Input, Source: "provider_usage"}
		}
		return out, nil
	}
	apiKey, err := unsealRouteAPIKey(d.runtime.Keys, grant.Route)
	if err != nil {
		if _, releaseErr := store.ReleaseNotSent(ctx, grant, nil); releaseErr != nil {
			return nil, mapGatewayGRPCError(releaseErr)
		}
		return nil, mapGatewayGRPCError(domain.ErrUnavailable)
	}
	out.ProjectAttemptId = grant.Attempt.String()
	out.Candidates = []*agentpb.GatewayCandidateChannel{buildGatewayCandidateProto(grant.Route, apiKey, 0, 0, false)}
	out.DeadlineMs = time.Until(grant.Call.Deadline).Milliseconds()
	return out, nil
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
	dispatchID, err := parse(req.GetDispatchId(), "dispatch_id", true)
	if err != nil || dispatchID != freezeID {
		return nil, status.Error(codes.InvalidArgument, "project dispatch must match the original freeze")
	}
	attemptID, err := parse(req.GetAttemptId(), "attempt_id", true)
	if err != nil {
		return nil, err
	}
	store := pg.New(d.runtime.DB, identity.Principal{}, nil)
	grant, err := store.ProjectEmbeddingAttempt(ctx, actorID, scopeID, projectID, freezeID, attemptID)
	if err != nil {
		return nil, mapGatewayGRPCError(err)
	}
	if req.GetChannelId() != grant.Route.ID.String() || req.GetPurchaseRevision() != strconv.FormatInt(grant.Route.PurchaseVersion, 10) ||
		req.GetCredentialVersion() != fmt.Sprintf("%s:%s", grant.Route.Credential, grant.Route.KeyID) {
		return nil, mapGatewayGRPCError(domain.ErrConflict)
	}
	state := grant.Record.State
	switch req.GetStatus() {
	case "failed_pre_send":
		if state == "sending" {
			released, err := store.ReleaseNotSent(ctx, grant, application.ErrNotSent)
			if err != nil {
				return nil, mapGatewayGRPCError(err)
			}
			state = released.State
		}
		if state != "released" {
			return nil, mapGatewayGRPCError(domain.ErrConflict)
		}
	case "succeeded":
		usage := req.GetUsage()
		lookupID := strings.TrimSpace(req.GetProviderRequestId())
		if usage.GetSource() != "provider_usage" || usage.GetInputTokens() < 1 || usage.GetInputTokens() > grant.Call.Model.MaxInput ||
			usage.GetInputTokens() != usage.GetTotalTokens() || usage.GetCachedInputTokens() != 0 || usage.GetCacheWriteTokens() != 0 ||
			usage.GetOutputTokens() != 0 || usage.GetReasoningTokens() != 0 || len(lookupID) == 0 || len(lookupID) > 256 {
			if err := store.Unknown(ctx, freezeID, attemptID); err != nil {
				return nil, mapGatewayGRPCError(err)
			}
			return &agentpb.SettleDispatchResponse{SettlementStatus: "reconciliation_required", ReceiptId: freezeID.String()}, nil
		}
		body, err := json.Marshal(req.GetVector())
		if err != nil {
			return nil, mapGatewayGRPCError(domain.ErrInvalid)
		}
		if _, err := domain.EmbeddingVector(body); err != nil {
			return nil, mapGatewayGRPCError(err)
		}
		meter := domain.Usage{Input: usage.GetInputTokens()}
		price, err := grant.Route.Purchase.Cost(meter)
		if err != nil {
			return nil, mapGatewayGRPCError(err)
		}
		if err := store.SaveReceipt(ctx, freezeID, attemptID, domain.Receipt{Body: body, Usage: meter, UpstreamID: lookupID, PurchaseMicros: price}); err != nil {
			return nil, mapGatewayGRPCError(err)
		}
		record, err := store.Settle(ctx, freezeID)
		if err != nil {
			return nil, mapGatewayGRPCError(err)
		}
		state = record.State
	case "unknown", "cancelled":
		if state == "sending" {
			if err := store.Unknown(ctx, freezeID, attemptID); err != nil {
				return nil, mapGatewayGRPCError(err)
			}
			state = "unknown"
		}
	default:
		return nil, mapGatewayGRPCError(domain.ErrInvalid)
	}
	if state != "released" && state != "settled" {
		state = "reconciliation_required"
	}
	return &agentpb.SettleDispatchResponse{SettlementStatus: state, ReceiptId: freezeID.String()}, nil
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
