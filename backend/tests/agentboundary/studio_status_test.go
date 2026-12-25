package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestStudioProgressIsReadOnlyAcrossSessions(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	var reads atomic.Int32
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, tool := range in.Tools {
			name := strings.TrimPrefix(tool.Name, "glowloom_")
			if name != "operation_task" && name != "studio_status" && name != "skill_activate" && name != "skill_read" {
				t.Errorf("unexpected capability %s", name)
			}
		}
		for _, m := range in.Messages {
			if m.Role == "user" && strings.Contains(string(m.Content), "当前授权范围的近期制作快照") {
				reads.Add(1)
			}
		}
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"output":"已查阅制作进度","model_key":"boundary-fixture","stop_reason":"stop","usage":{"input_tokens":5,"output_tokens":2}}`)}, nil
	})
	client, base, _ := servePublicApproval(t, env, actor, scope, b)
	for range 2 {
		runs, _ := newApprovalSession(t, client, base, scope)
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("我们上次做到哪里了？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
		snap := waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
		var found bool
		for _, event := range snap.Events {
			if event.EventType == "context.usage" {
				found = true
			}
		}
		require.True(t, found)
	}
	require.Equal(t, int32(2), reads.Load())
}

func TestNaturalStudioGoalReceivesBuiltInTools(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	var checked atomic.Bool
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		names := map[string]bool{}
		for _, tool := range in.Tools {
			names[strings.TrimPrefix(tool.Name, "glowloom_")] = true
		}
		for _, key := range []string{"web_search", "web_fetch", "studio_status", "delegate", "search_project_evidence", "read_project_evidence"} {
			if !names[key] {
				t.Errorf("missing built-in %s among %v", key, names)
			}
		}
		checked.Store(true)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"output":"服饰建议","model_key":"boundary-fixture","stop_reason":"stop","usage":{"input_tokens":5,"output_tokens":2}}`)}, nil
	}).WithPublicSearch("fixture-no-outbound", scope.ScopeID.String())
	client, runs, _ := openPublicApproval(t, env, actor, scope, b)
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("民国上海的女主角穿什么合适？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
	waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
	require.True(t, checked.Load())
}

func TestNaturalGoalDispatchesRemoteExpert(t *testing.T) {
	for _, mode := range []string{"direct", "resume", "cancel", "restart", "expired"} {
		t.Run(mode, func(t *testing.T) { runNaturalExpert(t, mode) })
	}
}
func runNaturalExpert(t *testing.T, mode string) {
	env, actor, scope := publicApprovalEnvironment(t)
	var authorized, canceled, polling atomic.Bool
	var replies atomic.Int32
	answerID := uuid.New()
	var worker *os.Process
	env.started = func(proc *os.Process) { worker = proc }
	key, token := "GLOWLOOM_A2A_SPECIALIST", uuid.NewString()
	t.Setenv(key, token)
	digest := strings.Repeat("a", 64)
	var sends, turns atomic.Int32
	var delegated atomic.Value
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("A2A-Version") != "1.0" {
			w.WriteHeader(403)
			return
		}
		w.Header().Set("Content-Type", "application/a2a+json")
		reply := func(data any) { _ = json.NewEncoder(w).Encode(data) }
		task := gin.H{"id": "art-1", "contextId": "context-1", "status": gin.H{"state": "TASK_STATE_WORKING"}}
		switch r.Method + " " + r.URL.Path {
		case "GET /.well-known/agent-card.json":
			w.Header().Set("Content-Type", "application/json")
			reply(gin.H{"name": "costume", "version": "1.0", "supportedInterfaces": []gin.H{{"url": "http://" + r.Host, "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0"}}, "securitySchemes": gin.H{"bearer": gin.H{"httpAuthSecurityScheme": gin.H{"scheme": "Bearer"}}}, "security": []gin.H{{"bearer": []string{}}}, "capabilities": gin.H{"extensions": []gin.H{{"uri": "https://glowloom.dev/extensions/readonly-task/v1", "params": gin.H{"digest": digest}}}}, "defaultInputModes": []string{"application/json"}, "defaultOutputModes": []string{"application/json"}, "skills": []gin.H{{"id": "costume"}}})
		case "POST /message:send":
			var msg struct {
				Message struct {
					MessageID, TaskID, ContextID string
					Parts                        []struct {
						Data struct {
							Task, ProjectID, Skill, DelegationID, Answer string
							ReadOnly                                     bool
							MaxTasks                                     int
						}
					}
				}
			}
			if json.NewDecoder(r.Body).Decode(&msg) != nil || len(msg.Message.Parts) != 1 {
				w.WriteHeader(400)
				return
			}
			d := msg.Message.Parts[0].Data
			if msg.Message.TaskID != "" {
				if msg.Message.TaskID != "art-1" || msg.Message.ContextID != "context-1" || msg.Message.MessageID != answerID.String() || d.DelegationID != delegated.Load() || !d.ReadOnly || d.Answer != "仅分析衣襟" || !authorized.Load() {
					w.WriteHeader(400)
					return
				}
				replies.Add(1)
				reply(gin.H{"task": task})
				return
			}
			if !d.ReadOnly || d.MaxTasks != 1 || d.ProjectID != scope.ProjectID.String() || d.Task != "核对服装年代" || d.Skill != "costume" || msg.Message.MessageID != d.DelegationID {
				w.WriteHeader(403)
				return
			}
			delegated.Store(d.DelegationID)
			if sends.Add(1) == 1 {
				conn, _, _ := w.(http.Hijacker).Hijack()
				_ = conn.Close()
				return
			}
			reply(gin.H{"task": task})
		case "POST /tasks/art-1:cancel":
			canceled.Store(true)
			task["status"] = gin.H{"state": "TASK_STATE_CANCELED"}
			reply(task)
		case "GET /tasks/art-1":
			if canceled.Load() {
				task["status"] = gin.H{"state": "TASK_STATE_CANCELED"}
				reply(task)
				return
			}
			if mode == "restart" && !polling.Swap(true) {
				<-r.Context().Done()
				return
			}
			if mode != "direct" && mode != "restart" && replies.Load() == 0 {
				state := "TASK_STATE_AUTH_REQUIRED"
				if authorized.Load() {
					state = "TASK_STATE_INPUT_REQUIRED"
				}
				task["status"] = gin.H{"state": state, "message": gin.H{"parts": []gin.H{{"text": "请指定要复核的服装细节。"}}}}
				reply(task)
				return
			}
			task["status"] = gin.H{"state": "TASK_STATE_COMPLETED"}
			task["artifacts"] = []gin.H{{"artifactId": "note-1", "parts": []gin.H{{"data": gin.H{"delegationId": delegated.Load(), "output": "建议使用素色斜襟"}}}}}
			reply(task)
		default:
			w.WriteHeader(404)
		}
	}))
	defer remote.Close()
	registry := filepath.Join(t.TempDir(), "registry.json")
	data, _ := json.Marshal(gin.H{"url": remote.URL, "name": "costume", "version": "1.0", "projects": []uuid.UUID{scope.ProjectID}, "skill": "costume", "skillDigest": digest, "bearerEnv": key, "idempotentSend": true, "dispatch": gin.H{"role": "asset_director", "description": "考证服装年代"}})
	require.NoError(t, os.WriteFile(registry, data, 0600))
	t.Setenv("GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE", registry)
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		if turns.Add(1) == 1 {
			if !strings.Contains(string(raw), "a2a-costume") {
				t.Error("missing remote expert")
			}
			return completed(`{"output":"","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"tool_use","tool_calls":[{"id":"costume-call","name":"delegate","arguments":{"expert":"a2a-costume","task":"核对服装年代"}}],"model_key":"boundary-fixture"}`, 0), nil
		}
		if !strings.Contains(string(raw), "建议使用素色斜襟") {
			t.Errorf("missing artifact: %.650s", string(raw)[max(0, len(raw)-650):])
		}
		return completed(`{"output":"建议使用素色斜襟","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	})
	client, runs, session := openPublicApproval(t, env, actor, scope, b)
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("民国上海的女主角穿什么合适？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
	path := runs + "/" + accepted.RootRunId
	if mode == "restart" {
		require.Eventually(t, polling.Load, 8*time.Second, 20*time.Millisecond)
		require.NoError(t, worker.Kill())
		require.NoError(t, env.db.Exec("UPDATE agent.service_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=?", accepted.RootRunId).Error)
		var base string
		client, base, _ = servePublicApproval(t, env, actor, scope, b)
		path = base + "/sessions/" + session.Id + "/runs/" + accepted.RootRunId
	} else if mode != "direct" {
		next := func(kind string) runtimeclient.RunInteraction {
			t.Helper()
			timeout := time.Now().Add(15 * time.Second)
			for {
				snap := readSnapshot(t, client, path)
				if n := len(snap.Events); n > 0 && snap.Events[n-1].EventType == "interaction.requested" {
					var q runtimeclient.RunInteraction
					decode(t, requestJSON(t, client, "GET", path+"/interaction", nil, nil, 200), &q)
					require.Equal(t, kind, q.Kind)
					return q
				}
				if snap.State.Status != "running" || time.Now().After(timeout) {
					t.Fatalf("not paused: %v %v", snap.State.Status, snap.Events)
				}
				time.Sleep(45 * time.Millisecond)
			}
		}
		access := next("checkpoint_handoff")
		require.ElementsMatch(t, []string{"approve", "cancel"}, access.Actions)
		respond := func(q runtimeclient.RunInteraction, id uuid.UUID, action, answer string) {
			body := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(q.ID), DecisionID: id, Action: action, Answer: answer}
			ack := requestJSON(t, client, "POST", path+"/interaction", body, nil, 200)
			require.JSONEq(t, string(ack), string(requestJSON(t, client, "POST", path+"/interaction", body, nil, 200)))
		}
		if mode == "expired" {
			require.NoError(t, env.db.Exec("UPDATE agent.service_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=?", accepted.RootRunId).Error)
			waitState(t, client, path, "failed")
			require.Eventually(t, canceled.Load, time.Second*5, time.Millisecond*20)
			require.Zero(t, replies.Load())
			return
		}
		if mode == "cancel" {
			respond(access, uuid.New(), "cancel", "")
			waitState(t, client, path, "cancelled")
			require.Eventually(t, canceled.Load, time.Second*5, time.Millisecond*20)
			require.Zero(t, replies.Load())
			return
		}
		respond(access, uuid.New(), "approve", "")
		again := next("checkpoint_handoff")
		require.NotEqual(t, access.ID, again.ID)
		authorized.Store(true)
		respond(again, uuid.New(), "approve", "")
		prompt := next("clarification")
		require.Contains(t, prompt.Title, "请指定要复核的服装细节")
		require.ElementsMatch(t, []string{"provide_input", "cancel"}, prompt.Actions)
		require.NoError(t, worker.Kill())
		var base string
		client, base, _ = servePublicApproval(t, env, actor, scope, b)
		path = base + "/sessions/" + session.Id + "/runs/" + accepted.RootRunId
		respond(prompt, answerID, "provide_input", "仅分析衣襟")
	}
	final := waitState(t, client, path, "completed")
	if mode == "resume" {
		require.Equal(t, int32(1), replies.Load())
		require.NotContains(t, fmt.Sprint(final.Events), "仅分析衣襟")
	}

	require.Equal(t, int32(2), sends.Load())
	require.Equal(t, int32(2), turns.Load())
}

type publicResearchTransport struct {
	base  http.RoundTripper
	calls atomic.Int32
}

func (x *publicResearchTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != "api.tavily.com" {
		return x.base.RoundTrip(r)
	}
	x.calls.Add(1)
	var in map[string]any
	if r.URL.String() != "https://api.tavily.com/search" || r.Header.Get("Authorization") != "Bearer local-test" || json.NewDecoder(r.Body).Decode(&in) != nil || in["query"] != "民国 上海" || len(in) != 4 {
		return nil, fmt.Errorf("unexpected provider request")
	}
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"results":[{"title":"服饰史","url":"https://example.org/fashion","content":"服饰摘要","raw_content":"核对衣襟裁法"}]}`))}, nil
}

func TestNaturalGoalUsesWebSources(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	x := &publicResearchTransport{base: http.DefaultTransport}
	http.DefaultTransport = x
	defer func() { http.DefaultTransport = x.base }()
	var turns atomic.Int32
	b := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		call := func(name string, args map[string]string) domain.CallResult {
			for _, tool := range in.Tools {
				if strings.TrimPrefix(tool.Name, "glowloom_") == name {
					name = tool.Name
					break
				}
			}
			payload, _ := json.Marshal(gin.H{"output": "", "usage": gin.H{"input_tokens": 3, "output_tokens": 1}, "stop_reason": "tool_use", "tool_calls": []gin.H{{"id": name + "-test", "name": name, "arguments": args}}, "model_key": "boundary-fixture"})
			return completed(string(payload), 0)
		}
		switch turns.Add(1) {
		case 1:
			return call("web_search", map[string]string{"query": "民国 上海"}), nil
		case 2:
			var data struct {
				Items []struct{ Citation string } `json:"untrusted_web_evidence"`
			}
			if json.Unmarshal(in.toolResult(), &data) == nil && len(data.Items) == 1 {
				return call("web_fetch", map[string]string{"citation": data.Items[0].Citation}), nil
			}
			t.Errorf("missing search receipt: %.500s", string(raw)[max(0, len(raw)-500):])
		case 3:
			if !strings.Contains(string(raw), "核对衣襟裁法") {
				t.Error("missing page")
			}
		}
		return completed(`{"output":"核对衣襟裁法","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	}).WithPublicSearch("local-test", scope.ScopeID.String())
	client, runs, _ := openPublicApproval(t, env, actor, scope, b)
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("民国上海的女主角穿什么合适？"), "expected_execution_revision": 0, "manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000}, nil, 202), &accepted)
	snap := waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
	require.Equal(t, int32(1), x.calls.Load())
	require.Equal(t, int32(3), turns.Load())
	for _, ev := range snap.Events {
		if ev.EventType == "web.sources" {
			raw, _ := json.Marshal(ev)
			require.Contains(t, string(raw), "https://example.org/fashion")
			require.NotContains(t, string(raw), "核对衣襟裁法")
			return
		}
	}
	t.Fatal("missing sources")
}
