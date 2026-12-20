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
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// The reviewer and the Go owner survive the actual loss of the Agent process.
// The reviewer works with versioned references, never an inline transcript.
func TestRemoteReviewResumesOriginalTaskAfterProcessLoss(t *testing.T) {
	t.Run("recover", func(t *testing.T) { testRemoteReview(t, false) })
	t.Run("cancel paused task", func(t *testing.T) { testRemoteReview(t, true) })
}

func testRemoteReview(t *testing.T, cancel bool) {
	env, actor, scope := publicApprovalEnvironment(t)
	pid := scope.ProjectID
	const method = "project-evidence-review"
	canvas, id := uuid.New(), uuid.New()
	require.NoError(t, env.db.Exec("INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'复核源')", canvas, pid).Error)
	const line = "箱子有一枚红铜扣。"
	require.NoError(t, env.db.Exec("INSERT INTO canvas.node(id,document_id,node_type,title,x,y,config) VALUES(?,?,'text','首集道具',0,0,jsonb_build_object('text',?::text))", id, canvas, line).Error)
	source, err := evidencepg.Read(env.db, pid, evidence.Reference{ID: id, Kind: "canvas_node"})
	require.NoError(t, err)
	require.Len(t, source.Items, 1)
	pin := source.Items[0].Reference

	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(context.Context, domain.Scope, uuid.UUID, json.RawMessage, int64) (domain.CallResult, error) {
		return completed(`{"output":"OK","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	})
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	internal := gin.New()
	boundary.BusinessHandler(businessToken).Register(internal)
	registerChatFixture(internal, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(internal)
	t.Cleanup(business.Close)

	pipelines := t.TempDir()
	pipeline := `{"id":"review-source","stages":[{"id":"check","name":"复核首集道具","role":"continuity_reviewer","skill":"project-evidence-review","remoteReview":true}]}`
	require.NoError(t, os.WriteFile(filepath.Join(pipelines, "review.json"), []byte(pipeline), 0600))
	registry := filepath.Join(t.TempDir(), "agents.json")
	t.Setenv("GLOWLOOM_AGENT_PIPELINES_DIRS", pipelines)
	t.Setenv("GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE", registry)
	const key = "GLOWLOOM_A2A_BOUNDARY_REVIEW"
	credential := uuid.NewString()
	t.Setenv(key, credential)
	var child *os.Process
	env.started = func(proc *os.Process) { child = proc }
	start := func() (*http.Client, string) {
		t.Helper()
		runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
		require.NoError(t, err)
		router := gin.New()
		api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
		agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithRunEvidence(boundary.RunEvidenceCurrent).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
		agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
		server := httptest.NewServer(router)
		t.Cleanup(server.Close)
		return server.Client(), server.URL + "/api/projects/" + pid.String() + "/agent"
	}
	client, base := start()
	var catalog []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &catalog)
	var digest string
	for _, v := range catalog {
		if v.BuiltinName == method {
			digest = v.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	taskID, contextID, artifactID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	var mu sync.Mutex
	var delegation, root, firstMessage string
	var submissions, reads int
	released, accessRestored := cancel, cancel
	var cancelled bool
	var cancelCalls int
	var answers int
	const answerText = "仅核对箱扣，不检查其他资料。"
	answerID := uuid.New()
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+credential || r.Header.Get("A2A-Version") != "1.0" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/a2a+json")
		reply := func(data any) {
			if err := json.NewEncoder(w).Encode(data); err != nil {
				t.Error(err)
			}
		}
		task := gin.H{"id": taskID, "contextId": contextID, "status": gin.H{"state": "TASK_STATE_WORKING"}}
		switch r.Method + " " + r.URL.Path {
		case "GET /.well-known/agent-card.json":
			w.Header().Set("Content-Type", "application/json")
			reply(gin.H{"name": "auditor", "version": "1.0", "supportedInterfaces": []gin.H{{"url": "http://" + r.Host, "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0"}},
				"securitySchemes": gin.H{"bearer": gin.H{"httpAuthSecurityScheme": gin.H{"scheme": "Bearer"}}}, "security": []gin.H{{"bearer": []string{}}},
				"capabilities":      gin.H{"extensions": []gin.H{{"uri": "https://glowloom.dev/extensions/continuity-review/v1", "params": gin.H{"digest": digest}}}},
				"defaultInputModes": []string{"application/json"}, "defaultOutputModes": []string{"application/json"}, "skills": []gin.H{{"id": method}}})
		case "POST /message:send":
			raw, _ := io.ReadAll(io.LimitReader(r.Body, 16384))
			var msg struct {
				Message struct {
					MessageID, TaskID, ContextID string
					Parts                        []struct {
						Data struct {
							RunID, ActorID, ProjectID, OrgID, ScopeID, DelegationID, Skill, SkillDigest, Answer string
							ReadOnly                                                                            bool
							Deadline                                                                            int64
							MaxTasks                                                                            int
							Sources                                                                             []struct {
								Key string
								evidence.Reference
							}
						}
					}
				}
			}
			if json.Unmarshal(raw, &msg) != nil || len(msg.Message.Parts) != 1 || strings.Contains(string(raw), line) || strings.Contains(string(raw), "excerpt") {
				w.WriteHeader(400)
				return
			}
			in := msg.Message.Parts[0].Data
			if msg.Message.TaskID != "" {
				if !accessRestored || msg.Message.TaskID != taskID || msg.Message.ContextID != contextID || msg.Message.MessageID != answerID.String() || in.DelegationID != delegation || !in.ReadOnly || in.Answer != answerText {
					w.WriteHeader(403)
					return
				}
				answers++
				reply(gin.H{"task": task})
				return
			}
			if in.ActorID != actor.ID.String() || in.ProjectID != pid.String() || in.OrgID != actor.OrgID.String() || in.ScopeID != actor.ScopeID.String() || !in.ReadOnly || in.Skill != method || in.SkillDigest != digest || in.MaxTasks != 1 || in.Deadline <= time.Now().UnixMilli() || len(in.Sources) != 1 || in.Sources[0].Key != "E1" || in.Sources[0].Reference != pin || in.DelegationID == "" || in.DelegationID != msg.Message.MessageID {
				w.WriteHeader(403)
				return
			}
			if firstMessage != "" && firstMessage != string(raw) {
				w.WriteHeader(409)
				return
			}
			submissions++
			root, delegation, firstMessage = in.RunID, in.DelegationID, string(raw)
			if submissions == 1 {
				// Drop the acknowledgement after acceptance. The only legal retry is
				// the same message ID and payload, never a replacement delegation.
				conn, _, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				_ = conn.Close()
				return
			}
			reply(gin.H{"task": task})
		case "POST /tasks/" + taskID + ":cancel":
			cancelCalls++
			cancelled = true
			// A transport failure is not a cancellation receipt. Query the same Task.
			w.WriteHeader(503)
		case "GET /tasks/" + taskID:
			reads++
			switch {
			case cancelled:
				task["status"] = gin.H{"state": "TASK_STATE_CANCELED"}
			case released && !accessRestored:
				task["status"] = gin.H{"state": "TASK_STATE_AUTH_REQUIRED"}
			case released && answers == 0:
				task["status"] = gin.H{"state": "TASK_STATE_INPUT_REQUIRED"}
			case released:
				current, err := evidencepg.Read(env.db, pid, pin)
				if err != nil || len(current.Items) != 1 || !strings.Contains(current.Items[0].Excerpt, "红铜扣") {
					w.WriteHeader(403)
					return
				}
				task["status"] = gin.H{"state": "TASK_STATE_COMPLETED"}
				finding := gin.H{"judgment": "supported", "statement": "首集箱子有红铜扣。", "citations": []string{"E1"}}
				part := gin.H{"mediaType": "application/json", "data": gin.H{"delegationId": delegation, "review": gin.H{"findings": []gin.H{finding}}}}
				task["artifacts"] = []gin.H{{"artifactId": artifactID, "parts": []gin.H{part}}}
			}
			reply(task)
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(remote.Close)
	registration, err := json.Marshal(gin.H{"url": remote.URL, "name": "auditor", "version": "1.0", "projects": []uuid.UUID{pid}, "skill": method, "skillDigest": digest, "bearerEnv": key, "idempotentSend": true})
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(registry, registration, 0600))
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", gin.H{"request_id": uuid.NewString(), "title": "异地复核"}, nil, 201), &session)
	path := "/sessions/" + session.Id + "/runs"
	var run runtimeclient.AcceptedRun
	body := gin.H{"request_id": uuid.NewString(), "input": boundaryDraft("核查首集的铜扣设定。"), "expected_execution_revision": 0, "budget_micros": 1000000,
		"manifest": gin.H{"pipeline_id": "review-source", "project_evidence": pin, "model_key": "boundary-fixture"}}
	decode(t, requestJSON(t, client, "POST", base+path, body, nil, 202), &run)
	path += "/" + run.RootRunId
	type record struct{ State, Task, Context, Delegation, Artifact string }
	saved := func() record {
		var row record
		require.NoError(t, env.db.Raw(`SELECT state,operations->'review'->>'taskId' AS task,operations->'review'->>'contextId' AS context,operations->'review'->>'delegationId' AS delegation,operations->'review'->>'artifactId' AS artifact FROM agent.plan_steps WHERE run_id=?`, run.RootRunId).Scan(&row).Error)
		return row
	}
	if !cancel {
		deadline := time.Now().Add(15 * time.Second)
		for {
			snapshot := readSnapshot(t, client, base+path)
			if snapshot.State.Status != "running" || time.Now().After(deadline) {
				t.Fatalf("remote task not bound: %+v, %+v, %+v", snapshot.State, snapshot.Events, saved())
			}
			if saved().Task == taskID {
				break
			}
			time.Sleep(35 * time.Millisecond)
		}
		require.NoError(t, child.Kill())
		mu.Lock()
		released = true
		mu.Unlock()
		client, base = start()
	}
	nextQuestion := func(kind string) runtimeclient.RunInteraction {
		t.Helper()
		timeout := time.Now().Add(23 * time.Second)
		for {
			snapshot := readSnapshot(t, client, base+path)
			if count := len(snapshot.Events); count > 0 && snapshot.Events[count-1].EventType == "interaction.requested" {
				var q runtimeclient.RunInteraction
				decode(t, requestJSON(t, client, "GET", base+path+"/interaction", nil, nil, 200), &q)
				require.Equal(t, kind, q.Kind)
				return q
			}
			if time.Now().After(timeout) || snapshot.State.Status != "running" {
				t.Fatalf("remote review not suspended: %+v %+v, %+v", snapshot.State, snapshot.Events, saved())
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	if cancel {
		prompt := nextQuestion("clarification")
		response := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(prompt.ID), DecisionID: uuid.New(), Action: "cancel"}
		requestJSON(t, client, "POST", base+path+"/interaction", response, nil, 200)
		waitState(t, client, base+path, "cancelled")
		var terminal string
		require.NoError(t, env.db.Raw("SELECT operations->'review'->>'state' FROM agent.plan_steps WHERE run_id=?", run.RootRunId).Scan(&terminal).Error)
		require.Equal(t, "TASK_STATE_CANCELED", terminal)
		mu.Lock()
		defer mu.Unlock()
		require.Equal(t, 1, cancelCalls)
		require.Zero(t, answers)
		return
	}
	access := nextQuestion("checkpoint_handoff")
	require.ElementsMatch(t, []string{"approve", "cancel"}, access.Actions)
	mu.Lock()
	accessRestored = true
	mu.Unlock()
	requestJSON(t, client, "POST", base+path+"/interaction", runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(access.ID), DecisionID: uuid.New(), Action: "approve"}, nil, 200)
	prompt := nextQuestion("clarification")
	require.ElementsMatch(t, []string{"provide_input", "cancel"}, prompt.Actions)
	require.NoError(t, child.Kill())
	client, base = start()
	response := runtimeclient.InteractionAnswer{InteractionID: uuid.MustParse(prompt.ID), DecisionID: answerID, Action: "provide_input", Answer: answerText}
	ack := requestJSON(t, client, "POST", base+path+"/interaction", response, nil, 200)
	require.JSONEq(t, string(ack), string(requestJSON(t, client, "POST", base+path+"/interaction", response, nil, 200)))
	completedRun := waitState(t, client, base+path, "completed")
	require.Contains(t, fmt.Sprint(completedRun.MessagesPage), "首集箱子有红铜扣")
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, run.RootRunId, root)
	require.Equal(t, 2, submissions)
	require.Positive(t, reads)
	require.Equal(t, 1, answers)
	require.NotContains(t, fmt.Sprint(completedRun.Events), answerText)
	var decisions int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent_business.control_decision WHERE root_run_id=?", root).Scan(&decisions).Error)
	require.Zero(t, decisions)
	require.Equal(t, record{State: "completed", Task: taskID, Context: contextID, Delegation: delegation, Artifact: artifactID}, saved())
}
