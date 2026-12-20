package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestImageProposalFlowReopensOriginalQuote(t *testing.T) {
	checkImageProposalFlow(t, "current")
}

func TestImageProposalFlowInvalidationAcrossRestarts(t *testing.T) {
	for _, stage := range []string{"before_approval", "before_delivery"} {
		t.Run(stage, func(t *testing.T) { checkImageProposalFlow(t, stage) })
	}
}

func checkImageProposalFlow(t *testing.T, expiry string) {
	t.Helper()
	env, actor, scope := publicApprovalEnvironment(t)
	store, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "grant/"+uuid.NewString(), 500))
	model := agentfixture.PublishFramedImageModel(t, store)
	provider := agentfixture.FramedReceipt(t, 36, 64)
	objects, _ := episodeObjects(t, env)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	t.Setenv("GLOWLOOM_AGENT_RECOVERY_POLL_MS", "500")
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	docs := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	editor := canvasfixture.NewService(docs)
	doc, err := editor.Create(t.Context(), actor, scope.ProjectID, uuid.NewString(), canvas.CreateInput{Name: "一张海报"})
	require.NoError(t, err)
	state, err := docs.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		n := calls.Add(1)
		for _, tool := range in.Tools {
			if tool.Name == "skill_activate" || tool.Name == "skill_read" {
				continue
			}
			name := strings.TrimPrefix(tool.Name, "glowloom_")
			if n == 1 || (name != "operation_quote" && name != "operation_propose" && name != "catalog_models") {
				return domain.CallResult{}, fmt.Errorf("unexpected step %d tool %s", n, name)
			}
		}
		if n == 1 {
			if !strings.Contains(string(raw), "整理站台光影") {
				return domain.CallResult{}, fmt.Errorf("wrong first step")
			}
			return completed(`{"output":"蓝色车灯透过雨幕","usage":{"input_tokens":22,"output_tokens":19},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		if n == 2 {
			if !strings.Contains(string(raw), "蓝色车灯透过雨幕") || !strings.Contains(string(raw), "9:16") {
				return domain.CallResult{}, fmt.Errorf("incomplete handoff")
			}
			return in.call(n, "operation_quote", map[string]any{"model_key": model.Name, "capability": model.Capability, "mode": "text2image", "prompt": "蓝色车灯透过雨幕", "params": map[string]string{"aspect_ratio": "9:16"}, "output_count": 1})
		}
		var op struct {
			ID uuid.UUID `json:"operation_id"`
		}
		if n != 3 || json.Unmarshal(in.toolResult(), &op) != nil || op.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("unexpected quote response at %d", n)
		}
		return in.call(n, "operation_propose", op)
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t)).WithGateway(runtime)
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	var worker *runtimeclient.RuntimeClient
	start := restartableRuntime(t, env, actor, scope, boundary, func(c *runtimeclient.RuntimeClient) { worker = c })
	client, base := start()
	var methods []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &methods)
	pin := map[string]string{}
	for _, method := range methods {
		if method.FlowEligible {
			pin[method.BuiltinName] = method.ResourceHash
		}
	}
	const terminal = "canvas-frame-proposal"
	require.Len(t, pin[terminal], 64)
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", gin.H{"request_id": uuid.NewString(), "title": "画面报价", "canvas_id": doc.ID}, nil, 201), &session)
	runs := "/sessions/" + session.Id + "/runs"
	nodes := []gin.H{
		{"id": "light", "title": "构图", "task": "整理站台光影", "after": []string{}, "skill": "proposal-questions", "digest": pin["proposal-questions"]},
		{"id": "price", "title": "报价", "task": "只生成一张图片", "after": []string{"light"}, "skill": terminal, "digest": pin[terminal]},
	}
	source := gin.H{"canvas_id": doc.ID, "revision": fmt.Sprint(state.CommandDocument.Revision), "commit_seq": fmt.Sprint(state.CommitSeq)}
	flow := gin.H{"source": source, "nodes": nodes}
	manifest := gin.H{"model_key": "boundary-fixture", "creation_flow": flow}
	submit := func(goal string, want int) []byte {
		t.Helper()
		return requestJSON(t, client, "POST", base+runs, gin.H{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": doc.ID, "input": boundaryDraft(goal), "budget_micros": 1000000, "manifest": manifest}, nil, want)
	}
	submit("只写提示词，暂不生成", 422)
	submit("帮我梳理提案", 422)
	require.Zero(t, calls.Load())
	var accepted runtimeclient.AcceptedRun
	decode(t, submit("按流程只生成一张竖图，9:16。", 202), &accepted)
	run := runs + "/" + accepted.RootRunId
	snap := waitState(t, client, base+run, "waiting_approval")
	proposal := snap.State.Proposal
	require.NotNil(t, proposal)
	require.Contains(t, fmt.Sprint(snap.Manifest["creation_flow"]), pin[terminal])
	require.Zero(t, provider.Sends)
	require.NoError(t, child.Kill())
	client, base = start()
	path := base + run
	resumed := waitState(t, client, path, "waiting_approval")
	require.Equal(t, proposal, resumed.State.Proposal)
	require.Equal(t, snap.Manifest["creation_flow"], resumed.Manifest["creation_flow"])
	require.EqualValues(t, 3, calls.Load())
	var id struct {
		ID uuid.UUID `json:"operation_id"`
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &id)
	require.NotEqual(t, uuid.Nil, id.ID)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	// The quick check closes the original quote through its owner. The longer
	// acceptance path waits for that same immutable quote to expire naturally.
	invalidate := func() {
		t.Helper()
		if os.Getenv("GLOWLOOM_TEST_AGENT_WAIT_FOR_EXPIRY") != "1" {
			require.NoError(t, gatewaypg.CloseQuotedCreation(t.Context(), env.db, id.ID))
			return
		}
		var deadline time.Time
		require.NoError(t, env.db.Raw("SELECT expires_at FROM ai.quote WHERE id=?", id.ID).Row().Scan(&deadline))
		require.True(t, deadline.After(time.Now()))
		t.Logf("Waiting for the original quote to expire at %s", deadline.UTC().Format(time.RFC3339Nano))
		select {
		case <-time.After(time.Until(deadline) + time.Second):
		case <-t.Context().Done():
			t.Fatal("test ended before quote expiry")
		}
	}
	want := "completed"
	expected := []string{"running", "waiting_approval", "running", "completed"}
	if expiry == "before_approval" {
		invalidate()
		requestJSON(t, client, "POST", path+"/commands", decision, nil, 409)
		var decisions int64
		require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=?", accepted.RootRunId).Scan(&decisions).Error)
		require.Zero(t, decisions)
		decision.Action, decision.RequestID = "reject", uuid.New()
		want = "cancelled"
		expected = []string{"running", "waiting_approval", "skipped"}
	}
	first := requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	require.JSONEq(t, string(first), string(requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)))
	// Stop between the Go transaction and dispatch. Only the restarted
	// runtime receives decisions, through the same relay used by the API.
	var pending int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=? AND delivery_state='pending' AND attempts=0", accepted.RootRunId).Scan(&pending).Error)
	require.EqualValues(t, 1, pending)
	require.NoError(t, child.Kill())
	if expiry == "before_delivery" {
		invalidate()
		want = "failed"
		expected = []string{"running", "waiting_approval", "running", "failed"}
	}
	client, base = start()
	path = base + run
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); worker.DeliverControls(ctx, boundary.Store, nil) }()
	t.Cleanup(func() { cancel(); <-done })
	final := waitState(t, client, path, want)
	var stages []string
	for _, ev := range final.Events {
		if ev.EventType == "plan.step.updated" && ev.Payload["step_id"] == "price" {
			stages = append(stages, fmt.Sprint(ev.Payload["status"]))
		}
	}
	require.Equal(t, expected, stages)
	require.Eventually(t, func() bool {
		var applied int64
		return env.db.Raw("SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=? AND delivery_state='applied' AND applied_receipt IS NOT NULL", accepted.RootRunId).Scan(&applied).Error == nil && applied == 1
	}, 10*time.Second, 100*time.Millisecond)
	after := readSSEFrame(t, client, path+"/events", snap.SnapshotCursor)
	require.Negative(t, cursorCompare(t, snap.SnapshotCursor, after))
	var orders []uuid.UUID
	require.NoError(t, env.db.Raw("SELECT id FROM ai.request WHERE run_id=?", accepted.RootRunId).Scan(&orders).Error)
	if expiry != "current" {
		require.Empty(t, orders)
		require.Zero(t, provider.Sends)
		if expiry == "before_delivery" {
			require.NotNil(t, final.State.Failure)
			require.Equal(t, "operation_not_admitted", (*final.State.Failure)["code"])
			var refusals int64
			require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND name='operation_confirm' AND status='failed' AND result->>'code'='operation_not_admitted'", accepted.RootRunId).Scan(&refusals).Error)
			require.EqualValues(t, 1, refusals)
		}
		wallet, readErr := store.Wallet(t.Context(), actor.ScopeID)
		require.NoError(t, readErr)
		require.Zero(t, wallet["held"])
		require.EqualValues(t, 3, calls.Load())
		require.JSONEq(t, string(first), string(requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)))
		return
	}
	require.Equal(t, []uuid.UUID{id.ID}, orders)
	_, err = (aigateway.Creation{Runtime: runtime}).Execute(t.Context(), taskruntime.Job{BusinessID: id.ID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), id.ID))
	require.NoError(t, runtime.Deliver(t.Context(), id.ID))
	require.Equal(t, 1, provider.Sends)
	var delivered []string
	require.NoError(t, env.db.Raw("SELECT manifest->>'aspect_ratio' FROM ai.output WHERE request_id=? and manifest->>'kind'='image'", id.ID).Scan(&delivered).Error)
	require.Equal(t, []string{"9:16"}, delivered)
	require.EqualValues(t, 3, calls.Load())
}
