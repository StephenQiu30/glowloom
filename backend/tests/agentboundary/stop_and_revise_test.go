package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/grpc"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// TestStopBeforeRevisingCanvas keeps the old model request in flight while a
// second client stops it. The late four-shot answer must never reach Canvas.
func TestStopBeforeRevisingCanvas(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN") == "" {
		t.Skip("requires an independent Canvas test database")
	}
	env, actor, scope := publicApprovalEnvironment(t)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	docID := uuid.New()
	scope.CanvasID = &docID
	var calls atomic.Int32
	blocked, release, returned := make(chan struct{}), make(chan struct{}), make(chan struct{})
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		step := calls.Add(1)
		switch step {
		case 1, 3:
			return in.call(step, "canvas_inspect", gin.H{"canvas_id": docID})
		case 2, 4:
			count, prefix := 2, "夜景"
			if step == 2 {
				count, prefix = 4, "白天"
				close(blocked)
				<-release
				defer close(returned)
			} else if !strings.Contains(string(raw), "两镜夜景") {
				return domain.CallResult{}, fmt.Errorf("missing updated instruction")
			}
			var nodes []gin.H
			for i := range count {
				nodes = append(nodes, gin.H{"ref": fmt.Sprintf("s%d", i+1), "kind": "text", "title": fmt.Sprintf("%s %d", prefix, i+1), "text": prefix + "的车站"})
			}
			return in.call(step, "canvas_create_scene", gin.H{"canvas_id": docID, "nodes": nodes})
		case 5:
			return completed(`{"output":"请查看画布上的两个镜头。","usage":{"input_tokens":5,"output_tokens":5},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected call %d", step)
		}
	})
	canvasDB, _ := isolatedCanvasMCP(t, env, boundary, scope, nil)
	client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
	other := &http.Client{Timeout: 10 * time.Second}
	defer other.CloseIdleConnections()
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", strings.Split(runs, "/sessions/")[0]+"/skills", nil, nil, 200), &skills)
	const method = "canvas-scene-builder"
	var pin string
	for _, skill := range skills {
		if skill.Enabled && skill.BuiltinName == method {
			pin = skill.ResourceHash
		}
	}
	require.Len(t, pin, 64)
	newInput := func(rev int64, goal string) gin.H {
		t.Helper()
		return gin.H{"request_id": uuid.NewString(), "expected_execution_revision": rev, "canvas_id": docID, "input": boundaryDraft(goal), "budget_micros": 1_000_000, "manifest": gin.H{"model_key": "boundary-fixture", "builtin_skills": []gin.H{{"name": method, "digest": pin}}}}
	}
	submit := func(c *http.Client, in gin.H) string {
		t.Helper()
		var run runtimeclient.AcceptedRun
		decode(t, requestJSON(t, c, "POST", runs, in, nil, 202), &run)
		return runs + "/" + run.RootRunId
	}
	first := submit(client, newInput(0, "将白天的车站画成四镜文字，写入当前画布。"))
	select {
	case <-blocked:
	case <-time.After(9 * time.Second):
		t.Fatalf("old worker did not reach barrier: %d %+v", calls.Load(), readSnapshot(t, client, first).State)
	}
	state := readSnapshot(t, other, first)
	require.Equal(t, "running", state.State.Status)
	auth, err := boundary.Store.ReadAuthority(t.Context(), actor, scope.ProjectID, uuid.MustParse(state.RootRunId))
	require.NoError(t, err)
	stop := domain.DecisionInput{Action: "stop", ExpectedAuthorizationRevision: auth.AuthorizationRevision, RequestID: uuid.New()}
	requestJSON(t, other, "POST", first+"/commands", stop, nil, 200)
	requestJSON(t, client, "POST", first+"/commands", stop, nil, 200)
	stopped := waitState(t, client, first, "cancelled")
	require.Equal(t, "cancelled", readSnapshot(t, other, first).State.Status)
	correction := newInput(stopped.State.ExecutionRevision, "改成两镜夜景，写入当前画布。")
	// A stop never erases an unsettled model call. A retry of this correction
	// is only admissible after the original call has a known outcome.
	denied := requestJSON(t, other, "POST", runs, correction, nil, 409)
	require.Contains(t, string(denied), "agent_authorization_blocked")
	require.EqualValues(t, 2, calls.Load())
	close(release)
	<-returned
	require.Eventually(t, func() bool {
		var n int
		err := env.db.Raw("SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND kind='model' AND status='completed'", state.RootRunId).Row().Scan(&n)
		return err == nil && n == 2
	}, 4*time.Second, 20*time.Millisecond)
	second := submit(other, correction)
	result := waitState(t, other, second, "completed")
	require.NotEqual(t, first, second)
	require.Equal(t, "cancelled", readSnapshot(t, client, first).State.Status)
	var titles []string
	require.NoError(t, canvasDB.Raw("SELECT title FROM canvas.node WHERE document_id=? AND NOT is_delete ORDER BY title", docID).Scan(&titles).Error)
	require.Equal(t, []string{"夜景 1", "夜景 2"}, titles)
	var revision int
	require.NoError(t, canvasDB.Raw("SELECT revision FROM canvas.document WHERE id=?", docID).Row().Scan(&revision))
	require.Equal(t, 2, revision)
	for _, row := range []struct {
		id     string
		writes int
	}{{state.RootRunId, 0}, {result.RootRunId, 1}} {
		var n int
		require.NoError(t, canvasDB.Raw("SELECT count(*) FROM canvas.mcp_call_receipt WHERE run_id=? AND receipt->>'name'='create_scene'", row.id).Row().Scan(&n))
		require.Equal(t, row.writes, n)
		require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", row.id).Row().Scan(&n))
		require.Zero(t, n)
	}
}
func isolatedCanvasMCP(t *testing.T, env nodeEnvironment, boundary *agentwire.Boundary, scope domain.Scope, notify func(uuid.UUID)) (*gorm.DB, *canvaswire.LifecycleClient) {
	t.Helper()
	return serveCanvasMCP(t, env, boundary, scope, notify, nil)
}

type liveCanvasRoutes struct {
	authorize canvaswire.ProjectSocketAuthority
	bind      func(*gorm.DB, canvaswire.LiveRuntime, *canvaswire.AuthorityClient) func(uuid.UUID)
}

func serveCanvasMCP(t *testing.T, env nodeEnvironment, boundary *agentwire.Boundary, scope domain.Scope, notify func(uuid.UUID), live *liveCanvasRoutes) (*gorm.DB, *canvaswire.LifecycleClient) {
	t.Helper()
	ctx := t.Context()
	dsn := requiredDSN(t, "GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN")
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})
	require.NoError(t, err)
	sql, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sql.Close() })
	var safe bool
	require.NoError(t, db.Raw("SELECT current_user='glowloom_canvas' AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname IN ('agent','workspace','media','identity','agent_business'))").Row().Scan(&safe))
	require.True(t, safe, "use a restricted Canvas-only database")
	if scope.CanvasID != nil {
		require.NoError(t, env.db.Exec("UPDATE workspace.project SET independent_canvas=true,initial_canvas_id=? WHERE id=?", *scope.CanvasID, scope.ProjectID).Error)
	}
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	rpc := grpc.NewServer(canvaswire.InternalKeepalive())
	authToken, lifecycleToken := uuid.NewString(), uuid.NewString()
	api := gin.New()
	server := httptest.NewServer(api)
	t.Cleanup(server.Close)
	runtime := canvasfixture.RuntimeClient(t)
	origin := "grpc://" + listener.Addr().String()
	authority, err := canvaswire.NewAuthorityClient(origin, authToken)
	require.NoError(t, err)
	t.Cleanup(func() { _ = authority.Close() })
	owner := canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(db), lifecycleToken).WithMutations(db, runtime)
	socketServer := canvaswire.NewAuthorityServer(boundary.Store, nil, authToken, server.URL).WithGrantProjectAuthority(canvaswire.WorkspaceGrantProjectAuthority(env.db)).WithMediaFacts(env.db)
	if live != nil {
		socketServer.WithProjectSocketAuthority(live.authorize)
		// Drafts commit over the lifecycle RPC, scenes over MCP. Both wake
		// the same live room in production, without waiting for a heartbeat.
		signal := live.bind(db, runtime, authority)
		owner.WithNotifications(signal)
		observer := notify
		notify = func(id uuid.UUID) {
			signal(id)
			if observer != nil {
				observer(id)
			}
		}
	}
	pb.RegisterCanvasLifecycleServer(rpc, owner)
	pb.RegisterCanvasAuthorityServer(rpc, socketServer)
	go func() { _ = rpc.Serve(listener) }()
	t.Cleanup(rpc.Stop)
	lifecycle, err := canvaswire.NewLifecycleClient(origin, lifecycleToken)
	require.NoError(t, err)
	t.Cleanup(func() { _ = lifecycle.Close() })
	if scope.CanvasID != nil {
		state, err := lifecycle.RegisterProject(ctx, canvas.ProjectRegistration{OperationID: uuid.New(), ProjectID: scope.ProjectID, CanvasID: *scope.CanvasID, OrgID: scope.OrgID, ScopeID: scope.ScopeID, Name: "再看一遍"})
		require.NoError(t, err)
		require.Equal(t, canvas.ProjectRegistered, state)
	}
	boundary.WithCanvasBindings(lifecycle)
	api.Any("/internal/canvas-mcp", gin.WrapH(agentwire.NewIndependentCanvasMCP(db, authority, runtime, notify)))
	canvasAgent := gin.WrapH(agentwire.NewCanvasImageAgent(db, authority))
	api.GET(agenthttp.CanvasAgentCardPath, canvasAgent)
	api.Any(agenthttp.CanvasAgentPath+"/*path", canvasAgent)
	t.Setenv("GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN", server.URL)
	return db, lifecycle
}

// TestCanvasSceneFlowAfterCommit kills the host before the independent owner
// can return the accepted scene. Recovery may inspect the receipt but not
// ask the model to reconstruct the graph or reapply any command.
func TestCanvasSceneFlowAfterCommit(t *testing.T) {
	t.Run("original", func(t *testing.T) { sceneRecovery(t, false) })
	t.Run("author_has_edited", func(t *testing.T) { sceneRecovery(t, true) })
}

func sceneRecovery(t *testing.T, changed bool) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_SERVICE_DB_DSN") == "" {
		t.Skip("requires an independent Canvas test database")
	}
	env, actor, scope := publicApprovalEnvironment(t)
	t.Setenv("GLOWLOOM_AGENT_RECOVERY_POLL_MS", "500")
	doc := uuid.New()
	scope.CanvasID = &doc
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		step := calls.Add(1)
		switch step {
		case 1:
			return in.call(step, "canvas_inspect", gin.H{"canvas_id": doc})
		case 2:
			return in.call(step, "canvas_create_scene", gin.H{"nodes": []gin.H{{"ref": "s1", "kind": "text", "title": "纸船", "text": "折起车票"}, {"ref": "s2", "kind": "text", "title": "水面", "text": "它漂向远方"}}, "edges": []gin.H{{"from": "s1", "to": "s2"}}})
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected model replay %d", step)
		}
	})
	committed, release := make(chan struct{}), make(chan struct{})
	var signalled atomic.Bool
	canvasDB, lifecycle := isolatedCanvasMCP(t, env, boundary, scope, func(id uuid.UUID) {
		if id == doc && signalled.CompareAndSwap(false, true) {
			close(committed)
			<-release
		}
	})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	start := restartableRuntime(t, env, actor, scope, boundary)
	client, base := start()
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &skills)
	var pin string
	for _, m := range skills {
		if m.Enabled && m.BuiltinName == "canvas-scene-builder" {
			pin = m.ResourceHash
		}
	}
	require.Len(t, pin, 64)
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", gin.H{"request_id": uuid.NewString(), "title": "回看", "canvas_id": doc}, nil, 201), &session)
	path := "/sessions/" + session.Id + "/runs"
	source := gin.H{"canvas_id": doc, "revision": "1", "commit_seq": "0"}
	steps := []gin.H{{"id": "arrange", "skill": "canvas-scene-builder", "digest": pin, "title": "布置", "task": "将纸船和水面两个镜头写入画布", "after": []string{}}}
	flow := gin.H{"nodes": steps, "source": source}
	body := gin.H{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": doc, "input": boundaryDraft("把两张文字卡按顺序连线，写入当前画布。"), "budget_micros": 1_000_000, "manifest": gin.H{"model_key": "boundary-fixture", "creation_flow": flow}}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", base+path, body, nil, 202), &run)
	endpoint := path + "/" + run.RootRunId
	select {
	case <-committed:
	case <-time.After(14 * time.Second):
		t.Fatalf("missing commit: %d %+v", calls.Load(), readSnapshot(t, client, base+endpoint).State)
	}
	require.NoError(t, child.Kill())
	close(release)
	want := "completed"
	expected := []string{"纸船", "水面"}
	if changed {
		// A manual edit after the receipt must keep its own revision.
		original, err := lifecycle.ProductionState(t.Context(), db, actor, doc)
		require.NoError(t, err)
		text := "这是手工修改的内容。"
		card := graph.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "手工补注", Config: graph.NodeConfig{Text: &text}}
		_, err = lifecycle.CommitProduction(t.Context(), db, actor, doc, canvas.YjsCommandInput{CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: original.CommandDocument.Revision, ExpectedCommitSeq: &original.CommitSeq, Operations: canvasfixture.Nodes([]graph.Node{card})})
		require.NoError(t, err)
		expected = append(expected, card.Title)
		want = "failed"
	}
	client, base = start()
	snapshot := waitStateWithin(t, client, base+endpoint, want, 40*time.Second)
	require.EqualValues(t, 2, calls.Load())
	var count int
	require.NoError(t, canvasDB.Raw("SELECT count(*) FROM canvas.mcp_call_receipt WHERE run_id=? AND receipt->>'name'='create_scene'", run.RootRunId).Row().Scan(&count))
	require.Equal(t, 1, count)
	var titles []string
	require.NoError(t, canvasDB.Raw("SELECT title FROM canvas.node WHERE document_id=? AND NOT is_delete", doc).Scan(&titles).Error)
	require.ElementsMatch(t, expected, titles)
	require.NoError(t, canvasDB.Raw("SELECT count(*) FROM canvas.edge WHERE document_id=?", doc).Row().Scan(&count))
	require.Equal(t, 1, count)
	raw, err := json.Marshal(snapshot.Events)
	require.NoError(t, err)
	if changed {
		require.NotContains(t, string(raw), "canvas.scene.applied")
		require.Contains(t, string(raw), "plan_step_write_receipt_unconfirmed")
		return
	}
	require.Equal(t, 1, strings.Count(string(raw), "canvas.scene.applied"))
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent.plan_steps WHERE run_id=? AND state='completed' AND operations::text LIKE '%receiptId%'", run.RootRunId).Row().Scan(&count))
	require.Equal(t, 1, count)
}
