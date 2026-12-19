package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func followupVideoModel(t *testing.T, store *gatewaypg.Store, model gateway.Model) gateway.Model {
	t.Helper()
	model.ID, model.Name, model.Protocol = uuid.New(), "followup-"+uuid.NewString(), "media"
	model.Capability, model.Modes, model.OutputPolicy = "video.generate", []string{"image2video"}, "provider_success_v1"
	model.Parameters = map[string]gateway.Parameter{"duration": {Type: "integer", Enum: []json.RawMessage{json.RawMessage("5")}}}
	model.Price.Output, model.Price.Request = 0, 100000
	require.NoError(t, store.PublishModel(t.Context(), model))
	cfg := catalog.ProviderConfig{AdapterKey: "openrouter", BaseURL: "https://openrouter.ai/api/v1", Region: "overseas", Capabilities: []string{"video"}, TimeoutSeconds: 30, ConcurrencyLimit: 1, RateLimitPerMin: 60}
	raw, err := json.Marshal(cfg)
	require.NoError(t, err)
	route := gateway.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "media", BaseURL: cfg.BaseURL, UpstreamModel: "fixture", Purchase: model.Price, DriverConfig: raw}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 100, 10000))
	return model
}

// The scripted model knows no asset ID. It can use only the verified image in
// its current context and the quote returned by the actual business MCP.
func TestPublicImageFollowupRequiresNewVideoApproval(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	store, text := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	image := agentfixture.PublishImageModel(t, store)
	video := followupVideoModel(t, store, text)
	provider := agentfixture.ImageReceipts(t, 2)
	objects, _ := episodeObjects(t, env)
	runtimeDB := agentfixture.BusinessDatabase(t, env.adminURL)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	var calls atomic.Int32
	assetPattern := regexp.MustCompile(`"asset_id":"([0-9a-f-]{36})"`)
	boundary := agentwire.NewBoundary(runtimeDB, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, offered := range in.Tools {
			if strings.TrimPrefix(offered.Name, "glowloom_") == "operation_result_reference" {
				return domain.CallResult{}, fmt.Errorf("private reader exposed")
			}
		}
		n := calls.Add(1)
		switch n {
		case 1:
			return in.call(n, "operation_quote", map[string]any{"model_key": image.Name, "capability": image.Capability, "mode": "text2image", "prompt": "车站", "output_count": 2, "params": map[string]string{"size": "1K"}})
		case 2, 4:
			var id struct {
				ID uuid.UUID `json:"operation_id"`
			}
			if json.Unmarshal(in.toolResult(), &id) != nil || id.ID == uuid.Nil {
				return domain.CallResult{}, fmt.Errorf("missing quote %d", n)
			}
			return in.call(n, "operation_propose", id)
		case 3:
			for _, msg := range in.Messages {
				if msg.Role != "user" {
					continue
				}
				var body string
				if json.Unmarshal(msg.Content, &body) != nil {
					continue
				}
				match := assetPattern.FindStringSubmatch(body)
				if len(match) != 2 {
					continue
				}
				return in.call(n, "operation_quote", map[string]any{"model_key": video.Name, "capability": video.Capability, "mode": "image2video", "prompt": "镜头推进", "params": map[string]int{"duration": 5}, "media_inputs": []any{map[string]string{"media_asset_id": match[1], "role": "first_frame"}}})
			}
		}
		return domain.CallResult{}, fmt.Errorf("unexpected model request or missing image at turn %d", n)
	}).WithGateway(runtime)
	client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
	start := func(goal string, version any) (string, uuid.UUID) {
		var accepted runtimeclient.AcceptedRun
		input := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": version, "input": boundaryDraft(goal), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10000000}
		decode(t, requestJSON(t, client, http.MethodPost, runs, input, nil, http.StatusAccepted), &accepted)
		return runs + "/" + accepted.RootRunId, uuid.MustParse(accepted.RootRunId)
	}
	first, _ := start("生成两张车站图片", 0)
	proposal := waitState(t, client, first, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	var candidate struct {
		ID uuid.UUID `json:"operation_id"`
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &candidate)
	require.NotEqual(t, uuid.Nil, candidate.ID)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	requestJSON(t, client, http.MethodPost, first+"/commands", decision, nil, http.StatusOK)
	previous := waitState(t, client, first, "completed").State
	creation := aigateway.Creation{Runtime: runtime}
	_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: candidate.ID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), candidate.ID))
	task, err := creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 2)
	var second uuid.UUID
	for _, out := range task.Outputs {
		if out.Sequence == 1 && out.MediaAssetID != nil {
			second = *out.MediaAssetID
		}
	}
	require.NotEqual(t, uuid.Nil, second)
	next, run := start("用第二张做五秒视频", previous.ExecutionRevision)
	nextProposal := waitState(t, client, next, "waiting_approval").State.Proposal
	require.NotNil(t, nextProposal)
	require.NotEqual(t, proposal.ProposalId, nextProposal.ProposalId)
	raw, err = json.Marshal(nextProposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &candidate)
	frozen, err := gatewaypg.ReadRunQuoteInputs(t.Context(), env.db, scope.ScopeID, scope.ActorID, run, []uuid.UUID{candidate.ID})
	require.NoError(t, err)
	require.Len(t, frozen, 1)
	require.Equal(t, "image2video", frozen[0].Mode)
	require.EqualValues(t, 5, frozen[0].Params["duration"])
	require.Len(t, frozen[0].References, 1)
	ref := frozen[0].References[0]
	require.Equal(t, "first_frame", ref.Role)
	require.Equal(t, second, ref.ID)
	require.Positive(t, ref.AssetRevision)
	// A confirmation card reads this public task view, never the private input contract.
	detail, err := creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Equal(t, "quoted", string(detail.Status))
	require.NotNil(t, detail.QuoteExpiresAt)
	require.NotNil(t, detail.QuoteMicros)
	require.NotNil(t, nextProposal.QuoteMicros)
	require.Equal(t, *nextProposal.QuoteMicros, *detail.QuoteMicros)
	require.JSONEq(t, `{"duration":5}`, string(detail.Params))
	require.Len(t, detail.Inputs, 2)
	require.Equal(t, "first_frame", detail.Inputs[0].Role)
	require.Equal(t, &second, detail.Inputs[0].MediaAssetID)
	require.Equal(t, "prompt", detail.Inputs[1].Role)
	decline := domain.DecisionInput{RequestID: uuid.New(), Action: "reject", ExpectedAuthorizationRevision: nextProposal.AuthorizationRevision, ProposalID: uuid.MustParse(nextProposal.ProposalId), CandidateHash: nextProposal.CandidateHash}
	requestJSON(t, client, http.MethodPost, next+"/commands", decline, nil, http.StatusOK)
	waitState(t, client, next, "cancelled")
	requestJSON(t, client, http.MethodPost, next+"/commands", decline, nil, http.StatusOK)
	var requests int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run).Row().Scan(&requests))
	require.Zero(t, requests)
	require.Equal(t, 1, provider.Sends)
	require.EqualValues(t, 4, calls.Load())
}
