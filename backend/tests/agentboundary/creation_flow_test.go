package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// Real Go HTTP, Agent child processes, Temporal, Postgres and Yjs. Kill exactly
// after Canvas committed, before the worker receives the delivery response.
func TestCreatorFlowRecoveryAtReviewAndCanvasCommit(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	t.Setenv("GLOWLOOM_AGENT_RECOVERY_POLL_MS", "500")
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	store := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	editor := canvasfixture.NewService(store)
	project := scope.ProjectID
	doc, err := editor.Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "车站短片"})
	require.NoError(t, err)
	text := "站牌后的那张纸条写着归途。"
	ref := canvasdomain.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "创作约束", Config: canvasdomain.NodeConfig{Text: &text}}
	_, err = editor.Edit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes([]canvasdomain.Node{ref})})
	require.NoError(t, err)
	before, err := store.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	var initCalls, storyCalls atomic.Int32
	const goal = "请按流程核对车站镜头，并把三张分镜草稿写入当前画布。"
	original := strings.Repeat("轨", 950) + "原版末尾短句"
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		prompt := string(raw)
		if !strings.Contains(prompt, text) || !strings.Contains(prompt, "核对车站镜头") {
			return domain.CallResult{}, fmt.Errorf("missing author input")
		}
		output := original
		switch {
		case strings.Contains(prompt, "整理站牌提案"):
			initCalls.Add(1)
		case strings.Contains(prompt, "生成本场镜头"):
			if !strings.Contains(prompt, "原版末尾短句") {
				return domain.CallResult{}, fmt.Errorf("incomplete input")
			}
			storyCalls.Add(1)
			output = `{"reply":"已备好三镜。","cards":[{"kind":"shot","title":"站牌","text":"远景，纸条在站牌后。"},{"kind":"shot","title":"回身","text":"中景，阿禾停下。"},{"kind":"shot","title":"纸条","text":"近景，归途二字。"}]}`
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected request")
		}
		out, _ := json.Marshal(gin.H{"output": output, "usage": gin.H{"input_tokens": 22, "output_tokens": 19}, "stop_reason": "stop", "model_key": "boundary-fixture"})
		return completed(string(out), 0), nil
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t))
	committed, release := make(chan struct{}), make(chan struct{})
	var stopped atomic.Bool
	boundary.WithCanvasNotification(func(id uuid.UUID) {
		if id == doc.ID && stopped.CompareAndSwap(false, true) {
			close(committed)
			<-release
		}
	})
	t.Cleanup(func() {
		if !stopped.Swap(true) {
			close(release)
		} else {
			select {
			case <-release:
			default:
				close(release)
			}
		}
	})
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	start := restartableRuntime(t, env, actor, scope, boundary)
	client, base := start()
	var methods []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &methods)
	pin := map[string]string{}
	for _, method := range methods {
		pin[method.BuiltinName] = method.ResourceHash
	}
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", gin.H{"request_id": uuid.NewString(), "title": "原稿", "canvas_id": doc.ID}, nil, 201), &session)
	require.NoError(t, env.db.Exec(`INSERT INTO agent.hitl_policies(id,scope_type,scope_id,mode,require_plan_review_min_steps) VALUES(?,'session',?,'strict',2)`, uuid.New(), session.Id).Error)
	runs := "/sessions/" + session.Id + "/runs"
	source := gin.H{"canvas_id": doc.ID, "revision": fmt.Sprint(before.CommandDocument.Revision), "commit_seq": fmt.Sprint(before.CommitSeq)}
	nodes := []gin.H{
		{"id": "outline", "title": "提案", "task": "整理站牌提案", "after": []string{}, "skill": "proposal-questions", "digest": pin["proposal-questions"]},
		{"id": "scene", "title": "分镜", "task": "生成本场镜头", "after": []string{"outline"}, "skill": "drama-scene-shots", "digest": pin["drama-scene-shots"]},
	}
	spec := gin.H{"source": source, "nodes": nodes}
	manifest := gin.H{"model_key": "boundary-fixture", "creation_flow": spec,
		"canvas_references": gin.H{"canvas_id": doc.ID, "revision": source["revision"], "commit_seq": source["commit_seq"], "node_ids": []uuid.UUID{ref.ID}}}
	input := gin.H{"request_id": uuid.NewString(), "canvas_id": doc.ID, "expected_execution_revision": 0, "input": boundaryDraft(goal), "budget_micros": 1000000, "manifest": manifest}
	nodes[0]["after"] = []string{"scene"}
	requestJSON(t, client, "POST", base+runs, input, nil, 422)
	nodes[0]["after"] = []string{}
	input["request_id"] = uuid.NewString()
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", base+runs, input, nil, 202), &run)
	path := runs + "/" + run.RootRunId
	question := func(kind string) runtimeclient.RunInteraction {
		t.Helper()
		deadline := time.Now().Add(16 * time.Second)
		for {
			snapshot := readSnapshot(t, client, base+path)
			if n := len(snapshot.Events); n > 0 && snapshot.Events[n-1].EventType == "interaction.requested" {
				var q runtimeclient.RunInteraction
				decode(t, requestJSON(t, client, "GET", base+path+"/interaction", nil, nil, 200), &q)
				if q.Status == "pending" && q.Kind == kind {
					return q
				}
			}
			if time.Now().After(deadline) || snapshot.State.Status == "failed" || snapshot.State.Status == "completed" {
				t.Fatalf("missing %s: %+v, %+v", kind, snapshot.State, snapshot.Events)
			}
			time.Sleep(35 * time.Millisecond)
		}
	}
	approve := func(q runtimeclient.RunInteraction) {
		t.Helper()
		decision := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(q.ID), DecisionID: uuid.New(), Action: "approve"}
		endpoint := base + path + "/interaction"
		result := requestJSON(t, client, "POST", endpoint, decision, nil, 200)
		require.JSONEq(t, string(result), string(requestJSON(t, client, "POST", endpoint, decision, nil, 200)))
	}
	first := question("plan_review")
	require.Zero(t, initCalls.Load())
	require.NoError(t, child.Kill())
	client, base = start()
	require.Equal(t, first.ID, question("plan_review").ID)
	approve(first)
	next := question("checkpoint_handoff")
	require.EqualValues(t, 1, initCalls.Load())
	require.Zero(t, storyCalls.Load())
	require.NoError(t, child.Kill())
	client, base = start()
	require.Equal(t, next.ID, question("checkpoint_handoff").ID)
	approve(next)
	select {
	case <-committed:
	case <-time.After(18 * time.Second):
		t.Fatalf("not committed: %+v", readSnapshot(t, client, base+path).State)
	}
	require.NoError(t, child.Kill())
	close(release)
	after, err := store.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	require.Len(t, after.Document.Nodes, 4)
	require.Equal(t, before.CommitSeq+1, after.CommitSeq)
	client, base = start()
	snapshot := waitState(t, client, base+path, "completed")
	var replay runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", base+runs, input, nil, 202), &replay)
	require.Equal(t, run.RootRunId, replay.RootRunId)
	require.Equal(t, run.ExecutionRevision, replay.ExecutionRevision)
	require.EqualValues(t, 1, initCalls.Load())
	require.EqualValues(t, 1, storyCalls.Load())
	final, err := store.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	require.Equal(t, after.CommitSeq, final.CommitSeq)
	require.Equal(t, after.Document.Nodes, final.Document.Nodes)
	var steps, receipts int64
	require.NoError(t, env.db.Raw(`SELECT count(*) FROM agent.plan_steps WHERE run_id=? AND state='completed' AND output_text IS NOT NULL`, run.RootRunId).Scan(&steps).Error)
	require.EqualValues(t, 2, steps)
	require.NoError(t, env.db.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND name='canvas_append_drafts' AND status='completed'`, run.RootRunId).Scan(&receipts).Error)
	require.EqualValues(t, 1, receipts)
	raw, err := json.Marshal(snapshot.Events)
	require.NoError(t, err)
	require.Contains(t, string(raw), `"canvas_draft"`)
	input["request_id"] = uuid.NewString()
	input["expected_execution_revision"] = 1
	requestJSON(t, client, "POST", base+runs, input, nil, 409)
	require.EqualValues(t, 1, storyCalls.Load())
}
func restartableRuntime(t *testing.T, env nodeEnvironment, actor identity.Principal, scope domain.Scope, boundary *agentwire.Boundary, ready ...func(*runtimeclient.RuntimeClient)) func() (*http.Client, string) {
	t.Helper()
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	internal := gin.New()
	boundary.BusinessHandler(businessToken).WithCanvasGrantIssuer(boundary.IssueCanvasGrant).Register(internal)
	registerChatFixture(internal, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(internal)
	t.Cleanup(business.Close)
	return func() (*http.Client, string) {
		t.Helper()
		runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
		require.NoError(t, err)
		for _, hook := range ready {
			hook(runtime)
		}
		router := gin.New()
		api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
		agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithRunEvidence(boundary.RunEvidenceCurrent).WithCanvasAccess(boundary.CheckCanvas).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
		agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
		server := httptest.NewServer(router)
		t.Cleanup(server.Close)
		return server.Client(), server.URL + "/api/projects/" + scope.ProjectID.String() + "/agent"
	}
}
