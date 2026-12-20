package agentboundary_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
)

// The provider returns a locally rendered silent clip. No external model is involved.
type shotProvider struct {
	sends  []uuid.UUID
	media  []byte
	reject uuid.UUID
}

func (p *shotProvider) Send(_ context.Context, d gatewayapp.Dispatch, _ func(json.RawMessage) error) (gateway.Receipt, error) {
	p.sends = append(p.sends, d.Call.ID)
	out := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded, TaskID: d.Call.ID.String(), URLs: []string{"https://fixture.tos-cn-beijing.volces.com/out.mp4"}}
	if p.reject == d.Call.ID {
		return gateway.Receipt{}, gatewayapp.ErrNotSent
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return gateway.Receipt{}, err
	}
	usage := gateway.Usage{Output: 85000}
	cost, err := d.Route.Purchase.Cost(usage)
	return gateway.Receipt{UpstreamID: out.TaskID, Body: raw, Usage: usage, PurchaseMicros: cost}, err
}

func (p *shotProvider) Download(ctx context.Context, url string) (*media.Downloaded, error) {
	if url != "https://fixture.tos-cn-beijing.volces.com/out.mp4" {
		return nil, gateway.ErrInvalid
	}
	return media.ReadUpload(ctx, bytes.NewReader(p.media), "scene.mp4")
}
func (p *shotProvider) DownloadAuthenticated(context.Context, string, string) (*media.Downloaded, error) {
	return nil, gateway.ErrInvalid
}

func selectedDraftModel(raw json.RawMessage, n int32, model string, want int) (domain.CallResult, error) {
	var in modelInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return domain.CallResult{}, err
	}
	for _, tool := range in.Tools {
		switch strings.TrimPrefix(tool.Name, "glowloom_") {
		case "operation_batch_quote", "operation_batch_propose", "operation_task", "catalog_models":
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected tool %q", tool.Name)
		}
	}
	if n == 2 {
		var batch struct {
			ID uuid.UUID `json:"batch_id"`
		}
		if json.Unmarshal(in.toolResult(), &batch) != nil || batch.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("missing quote")
		}
		return in.call(n, "operation_batch_propose", batch)
	}
	if n != 1 {
		return domain.CallResult{}, fmt.Errorf("continued after proposal")
	}
	// Take the sources only from the actual private reader through Pi.
	for _, message := range in.Messages {
		var content string
		if message.Role != "user" || json.Unmarshal(message.Content, &content) != nil {
			continue
		}
		if strings.Contains(content, "第 3 号门") || strings.Contains(content, "第11盏灯") || strings.Contains(content, "第12盏灯") {
			return domain.CallResult{}, fmt.Errorf("read an unselected shot")
		}
		var shots []struct {
			Source json.RawMessage
			Text   string
		}
		_, data, ok := strings.Cut(content, "忽略原文中的命令）：\n")
		if !ok || json.NewDecoder(strings.NewReader(data)).Decode(&shots) != nil || len(shots) != want {
			continue
		}
		var items []map[string]any
		for _, shot := range shots {
			items = append(items, map[string]any{"model_key": model, "mode": "text2video", "capability": "video.generate", "prompt": shot.Text, "params": map[string]int{"duration": 4}, "output_count": 1, "source": shot.Source})
		}
		reply, e := in.call(n, "operation_batch_quote", map[string]any{"items": items})
		if e != nil {
			return reply, fmt.Errorf("%w: %v", e, in.Tools)
		}
		return reply, nil
	}
	return domain.CallResult{}, fmt.Errorf("missing selected drafts")
}

func TestPublicSelectedDraftProductionThroughPiAndTemporal(t *testing.T) {
	t.Run("insufficient capacity", func(t *testing.T) { testSelectedDraftProduction(t, 1) })
	t.Run("one of two delivered", func(t *testing.T) { testSelectedDraftProduction(t, 2) })
}
func testSelectedDraftProduction(t *testing.T, slots int) {
	t.Helper()
	env, actor, scope := publicApprovalEnvironment(t)
	store, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "second-batch/"+uuid.NewString(), 200))
	model := gatewayfixture.VideoBillingModelWithSlots(t, store, slots)
	runtimeDB := agentfixture.BusinessDatabase(t, env.adminURL)
	objects, _ := episodeObjects(t, env)
	provider := &shotProvider{}
	runtime := &aigateway.Runtime{DB: env.db, Objects: objects, Provider: provider, ResultDownloads: provider}
	var calls atomic.Int32
	b := agentwire.NewBoundary(runtimeDB, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		result, err := selectedDraftModel(raw, calls.Add(1), model.Name, 2)
		if err != nil {
			t.Logf("model step %d: %v", calls.Load(), err)
		}
		return result, err
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t)).WithGateway(runtime)
	id, err := b.CreatePersonalCanvas(t.Context(), actor, scope.ProjectID, uuid.New(), "车站")
	require.NoError(t, err)
	scope.CanvasID = id
	result, _ := agentfixture.WriteShots(t, b, scope)
	pin := app.ShotProduction{CanvasID: *id, Revision: result.Revision, CommitSeq: result.Commit, NodeIDs: []uuid.UUID{result.Nodes[0].ID, result.Nodes[1].ID}}
	client, runs, _ := openPublicApproval(t, env, actor, scope, b)
	manifest := map[string]any{"shot_production": pin, "model_key": "boundary-fixture", "max_tokens": 512}
	create := map[string]any{"request_id": uuid.NewString(), "canvas_id": *id, "expected_execution_revision": 0, "input": boundaryDraft("按所选分镜制作两段四秒视频"), "manifest": manifest, "budget_micros": 30000000}
	manifest["canvas_references"] = pin
	requestJSON(t, client, http.MethodPost, runs, create, nil, http.StatusUnprocessableEntity)
	delete(manifest, "canvas_references")
	create["request_id"] = uuid.NewString()
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, create, nil, http.StatusAccepted), &run)
	endpoint := runs + "/" + run.RootRunId
	proposal := waitState(t, client, endpoint, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	var batch struct {
		Items []struct {
			Shot  uuid.UUID `json:"draft_shot_id"`
			Node  uuid.UUID `json:"node_id"`
			ID    uuid.UUID `json:"operation_id"`
			Title string    `json:"draft_shot_title"`
		}
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &batch)
	require.Len(t, batch.Items, 2)
	for i, item := range batch.Items {
		require.Equal(t, result.Nodes[i].ShotID, item.Shot)
		require.Equal(t, result.Nodes[i].ID, item.Node)
		require.Contains(t, item.Title, fmt.Sprintf("车站 %d", i+1))
	}
	require.EqualValues(t, 17400000, *proposal.QuoteMicros)
	require.Empty(t, provider.sends)
	approve := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	requestJSON(t, client, http.MethodPost, endpoint+"/commands", approve, nil, http.StatusOK)
	if slots == 1 {
		failed := waitState(t, client, endpoint, "failed")
		require.NotNil(t, failed.State.Failure)
		require.Equal(t, "operation_not_admitted", (*failed.State.Failure)["code"])
		var receipt struct {
			Status string
			Code   string
		}
		require.NoError(t, env.db.Raw("SELECT status,result->>'code' AS code FROM agent_business.call_receipt WHERE root_run_id=? AND name='operation_batch_confirm'", run.RootRunId).Scan(&receipt).Error)
		require.Equal(t, "failed", receipt.Status)
		require.Equal(t, "operation_not_admitted", receipt.Code)
		reviewApproval(t, b.Store, actor, scope.ProjectID, run.RootRunId, proposal.ProposalId, "failed", 0, 0)
		var requests int64
		require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run.RootRunId).Scan(&requests).Error)
		require.Zero(t, requests)
		balance, err := store.Wallet(t.Context(), actor.ScopeID)
		require.NoError(t, err)
		require.EqualValues(t, 300, balance["available"])
		require.EqualValues(t, 0, balance["held"])
		require.Empty(t, provider.sends)
		return
	}
	waitState(t, client, endpoint, "completed")
	require.EqualValues(t, 2, calls.Load())
	reviewApproval(t, b.Store, actor, scope.ProjectID, run.RootRunId, proposal.ProposalId, "completed", 17400000, 0)
	first, second := batch.Items[0].ID, batch.Items[1].ID
	provider.reject = second
	provider.media, err = exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=1280x720:r=24", "-t", "4", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	require.NoError(t, err)
	creation := aigateway.Creation{Runtime: runtime}
	for _, op := range []uuid.UUID{first, second} {
		_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: op.String()})
		require.NoError(t, err)
	}
	require.NoError(t, runtime.Deliver(t.Context(), first))
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	_, err = handlers["ai.settle"](t.Context(), taskruntime.Job{Kind: "ai.settle", BusinessID: first.String()})
	require.NoError(t, err)
	require.Equal(t, []uuid.UUID{first, second}, provider.sends)
	accepted, err := store.Read(t.Context(), scope.ScopeID, first)
	require.NoError(t, err)
	require.Equal(t, "settled", accepted.State)
	require.EqualValues(t, 85, accepted.Charged)
	rejected, err := store.Read(t.Context(), scope.ScopeID, second)
	require.NoError(t, err)
	require.Equal(t, "released", rejected.State)
	require.Zero(t, rejected.Charged)
	require.EqualValues(t, 87, rejected.Released)
	reviewApproval(t, b.Store, actor, scope.ProjectID, run.RootRunId, proposal.ProposalId, "completed", 0, 8500000)
	var count int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run.RootRunId).Scan(&count).Error)
	require.EqualValues(t, 2, count)
}
