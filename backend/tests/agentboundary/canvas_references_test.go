package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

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
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestPublicRegisteredSkillReadsCurrentCanvasReference(t *testing.T) {
	t.Setenv("GLOWLOOM_AGENT_ORCHESTRATOR_MODE", "rule_only")
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	store := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	editor := canvasfixture.NewService(store)
	create := func(name string) uuid.UUID {
		t.Helper()
		doc, err := editor.Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: name})
		require.NoError(t, err)
		return doc.ID
	}
	current, other := create("当前画布"), create("同一项目的另一张画布")
	textNode := func(title, text string) canvasdomain.Node {
		return canvasdomain.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: title, Config: canvasdomain.NodeConfig{Text: &text}}
	}
	const selectedText, otherText = "纸风筝上缝着三颗铜铃。", "未选中的台词：青石桥下。"
	reference := textNode("镜头备注", selectedText)
	_, err := editor.Edit(t.Context(), actor, current, uuid.NewString(), canvasfixture.EditInput{
		Operations: canvasfixture.Nodes([]canvasdomain.Node{reference, textNode("其他备注", otherText)}),
	})
	require.NoError(t, err)
	state, err := store.LoadYjs(t.Context(), actor, current)
	require.NoError(t, err)

	// The public handler uses the fixture identity and model. The database,
	// published skill catalog, scoped MCP read and Agent run are real.
	const goal = "根据我引用的备注，列出待确认的提案问题。"
	var calls atomic.Int32
	const updatedText = "纸风筝上现在只有两根红线。"
	const review = "请根据当前画布引用的备注做素材说明核查，指出缺证之处，只给建议，不改动画布。"
	var method atomic.Value
	method.Store("original")
	boundary := agentwire.NewBoundary(db, func(_ context.Context, scope domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		calls.Add(1)
		var model modelInput
		if err := json.Unmarshal(raw, &model); err != nil {
			return domain.CallResult{}, err
		}
		var includesReference, includesSkill bool
		currentMethod := method.Load().(string)
		if currentMethod == "revision" {
			if strings.Contains(string(raw), otherText) || strings.Contains(string(raw), selectedText) || !strings.Contains(string(raw), updatedText) || !strings.Contains(string(raw), "作者允许按本次读取的最新修订") {
				return domain.CallResult{}, fmt.Errorf("incorrect revision or overread")
			}
			return completed(`{"output":"新版本为红线。","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		question := goal
		if currentMethod != "original" {
			question = review
		}
		hasExpert := false
		for _, message := range model.Messages {
			body := string(message.Content)
			if strings.Contains(body, otherText) {
				return domain.CallResult{}, fmt.Errorf("unselected node text reached model")
			}
			if message.Role == "user" && strings.Contains(body, question) && strings.Contains(body, selectedText) {
				includesReference = true
			}
			hasExpert = hasExpert || strings.Contains(body, "比对素材说明与当前可见证据")
			includesSkill = includesSkill || strings.Contains(body, "每个问题引用触发它的短句")
		}
		if scope.CanvasID == nil || *scope.CanvasID != current || !includesReference || ((currentMethod == "original" || currentMethod == "proposal-questions") && !includesSkill) || (currentMethod == "material-check") != hasExpert {
			return domain.CallResult{}, fmt.Errorf("model missing bound canvas, selected text or registered skill instructions")
		}
		return completed(`{"output":"请确认铜铃出现在哪个镜头。","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t))
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	businessRouter := gin.New()
	boundary.BusinessHandler(businessToken).Register(businessRouter)
	registerChatFixture(businessRouter, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(businessRouter)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
	require.NoError(t, err)
	router := gin.New()
	api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithCanvasAccess(boundary.CheckCanvas).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
	agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(router)
	t.Cleanup(public.Close)
	client, base := public.Client(), public.URL+"/api/projects/"+project.String()+"/agent"
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, http.MethodGet, base+"/skills", nil, nil, http.StatusOK), &skills)
	var digest string
	for _, skill := range skills {
		if skill.BuiltinName == "proposal-questions" && skill.Enabled {
			digest = skill.ResourceHash
		}
	}
	require.Len(t, digest, 64)

	for _, tc := range []struct {
		name     string
		bound    uuid.UUID
		revision int64
		want     string
	}{
		{"current", current, state.CommandDocument.Revision, "completed"},
		{"stale revision", current, state.CommandDocument.Revision - 1, "failed"},
		{"other canvas in same project", other, state.CommandDocument.Revision, "failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var session runtimeclient.SessionView
			sessionBody := map[string]any{
				"request_id": uuid.NewString(), "canvas_id": tc.bound, "title": "核对备注",
			}
			decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", sessionBody, nil, http.StatusCreated), &session)
			endpoint := base + "/sessions/" + session.Id + "/runs"
			pin := map[string]any{
				"canvas_id": current, "node_ids": []uuid.UUID{reference.ID},
				"revision": fmt.Sprint(tc.revision), "commit_seq": fmt.Sprint(state.CommitSeq),
			}
			body := map[string]any{
				"request_id": uuid.NewString(), "expected_execution_revision": 0,
				"canvas_id": tc.bound, "input": boundaryDraft(goal), "budget_micros": 1000000,
				"manifest": map[string]any{
					"model_key": "boundary-fixture", "canvas_references": pin,
					"builtin_skills": []map[string]string{{"name": "proposal-questions", "digest": digest}},
				},
			}
			var accepted runtimeclient.AcceptedRun
			decode(t, requestJSON(t, client, http.MethodPost, endpoint, body, nil, http.StatusAccepted), &accepted)
			result := waitState(t, client, endpoint+"/"+accepted.RootRunId, tc.want)
			require.Contains(t, fmt.Sprint(result.Manifest["builtin_skills"]), digest)
			require.Contains(t, fmt.Sprint(result.Manifest["canvas_references"]), reference.ID.String())
			if tc.want == "failed" {
				require.Contains(t, fmt.Sprint(result.Events), "domain_dependency_unavailable")
				require.Contains(t, fmt.Sprint(result.Events), "input_issue")
				require.NotContains(t, fmt.Sprint(result.Events), selectedText)
				require.NotContains(t, fmt.Sprint(result.Events), otherText)
			} else {
				require.Contains(t, fmt.Sprint(result.MessagesPage), "请确认铜铃出现在哪个镜头。")
				require.Contains(t, fmt.Sprint(result.Events), "input_observation")
			}
		})
	}
	require.EqualValues(t, 1, calls.Load())
	t.Run("same_work", func(t *testing.T) {
		compareReviewRoutes(t, client, base, review, current, reference.ID, fmt.Sprint(state.CommandDocument.Revision), fmt.Sprint(state.CommitSeq), skills, func(name string) int32 { method.Store(name); return calls.Load() }, func(t *testing.T, run string) {
			var receipts []string
			require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool'", run).Scan(&receipts).Error)
			require.Equal(t, []string{"canvas_selection_read"}, receipts)
			var dispatched int64
			require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run).Scan(&dispatched).Error)
			require.Zero(t, dispatched)
		})
		after, err := store.LoadYjs(t.Context(), actor, current)
		require.NoError(t, err)
		require.Equal(t, state.CommandDocument, after.CommandDocument)
	})
	t.Run("changed_reference_in_large_canvas", func(t *testing.T) {
		method.Store("revision")
		for i := 0; i < 4; i++ {
			var filler []canvasdomain.Node
			for j := range 75 {
				filler = append(filler, textNode(fmt.Sprintf("其他备注 %03d", 75*i+j), strings.Repeat(otherText, 12)))
			}
			_, e := editor.Edit(t.Context(), actor, current, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes(filler)})
			require.NoError(t, e)
		}
		beforeEdit := episodeNode(t, state, reference.ID)
		edit := editorField(t, beforeEdit, "text_content", map[string]string{"text": updatedText})
		_, e := editor.Edit(t.Context(), actor, current, uuid.NewString(), canvasfixture.EditInput{Operations: []canvasdomain.Operation{edit}})
		require.NoError(t, e)
		after, e := store.LoadYjs(t.Context(), actor, current)
		require.NoError(t, e)
		require.Len(t, after.CommandDocument.Nodes, 302)
		for _, tc := range []struct {
			goal, answer string
			reads, model int
		}{
			{"只看旧版，不要用最新版，请复查引用节点。", "可以改用同一节点的最新版本复查吗", 1, 0},
			{"允许按最新版本复查引用的画布节点，只给建议。", "新版本为红线", 2, 1},
		} {
			before := calls.Load()
			var session runtimeclient.SessionView
			decode(t, requestJSON(t, client, "POST", base+"/sessions", map[string]any{"request_id": uuid.NewString(), "canvas_id": current, "title": "引用核验"}, nil, 201), &session)
			endpoint := base + "/sessions/" + session.Id + "/runs"
			pin := map[string]any{"canvas_id": current, "node_ids": []uuid.UUID{reference.ID}, "revision": fmt.Sprint(state.CommandDocument.Revision), "commit_seq": fmt.Sprint(state.CommitSeq)}
			var accepted runtimeclient.AcceptedRun
			body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": current, "input": boundaryDraft(tc.goal), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "canvas_references": pin}}
			decode(t, requestJSON(t, client, "POST", endpoint, body, nil, 202), &accepted)
			result := waitState(t, client, endpoint+"/"+accepted.RootRunId, "completed")
			require.Contains(t, fmt.Sprint(result.MessagesPage), tc.answer)
			require.EqualValues(t, tc.model, calls.Load()-before)
			var rows []struct {
				Name, Code   string
				Bytes, Items int
			}
			require.NoError(t, env.db.Raw(`SELECT name, COALESCE(result->>'state','') AS code, octet_length(result::text) AS bytes, COALESCE(jsonb_array_length(result->'nodes'),0) AS items FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool' ORDER BY created_at`, accepted.RootRunId).Scan(&rows).Error)
			require.Len(t, rows, tc.reads)
			require.Equal(t, "source_changed", rows[0].Code)
			require.Zero(t, rows[0].Items)
			for _, r := range rows {
				require.Equal(t, "canvas_selection_read", r.Name)
				require.Less(t, r.Bytes, 2000)
			}
			require.Equal(t, tc.model, rows[len(rows)-1].Items)
			t.Logf("nodes=302 model_calls=%d read_receipts=%+v", tc.model, rows)
		}
		latest, e := store.LoadYjs(t.Context(), actor, current)
		require.NoError(t, e)
		require.Equal(t, after.CommandDocument, latest.CommandDocument)
	})
}

// A controlled answer tests routing and provenance only. Quality comparisons use
// held-out work and separate judging, never the answer in this fixture.
func compareReviewRoutes(t *testing.T, client *http.Client, base, question string, canvasID, nodeID uuid.UUID, revision, seq string, catalog []domain.SkillVersion, observe func(string) int32, audit func(*testing.T, string)) {
	t.Helper()
	methods := make(map[string]string)
	for _, skill := range catalog {
		if skill.Enabled {
			methods[skill.BuiltinName] = skill.ResourceHash
		}
	}
	const expert = "material-check"
	var offered string
	for _, route := range []string{"", "proposal-questions", expert} {
		label := route
		if label == "" {
			label = "producer"
		}
		t.Run(label, func(t *testing.T) {
			before := observe(route)
			var session runtimeclient.SessionView
			decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", map[string]any{"request_id": uuid.NewString(), "canvas_id": canvasID, "title": "核对备注"}, nil, http.StatusCreated), &session)
			manifest := map[string]any{"model_key": "boundary-fixture", "canvas_references": map[string]any{"canvas_id": canvasID, "revision": revision, "commit_seq": seq, "node_ids": []uuid.UUID{nodeID}}}
			if route != "" {
				digest := methods[route]
				require.Len(t, digest, 64)
				if route == expert {
					require.Equal(t, digest, offered)
					digest = offered
				}
				manifest["builtin_skills"] = []map[string]string{{"name": route, "digest": digest}}
			}
			body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": canvasID, "input": boundaryDraft(question), "budget_micros": 1000000, "manifest": manifest}
			endpoint := base + "/sessions/" + session.Id + "/runs"
			var accepted runtimeclient.AcceptedRun
			decode(t, requestJSON(t, client, http.MethodPost, endpoint, body, nil, http.StatusAccepted), &accepted)
			snap := waitState(t, client, endpoint+"/"+accepted.RootRunId, "completed")
			require.Equal(t, before+1, observe(route))
			require.Contains(t, fmt.Sprint(snap.MessagesPage), "请确认铜铃出现在哪个镜头。")
			started, finished := 0, 0
			for _, event := range snap.Events {
				switch event.EventType {
				case "run.completed":
					if route != "" {
						continue
					}
					raw, err := json.Marshal(event.Payload["intent"])
					require.NoError(t, err)
					var intent struct {
						Pins []struct{ Name, Digest string } `json:"recommended_pins"`
					}
					require.NoError(t, json.Unmarshal(raw, &intent))
					for _, pin := range intent.Pins {
						if pin.Name == expert {
							offered = pin.Digest
						}
					}
					require.Equal(t, methods[expert], offered, "intent %s", raw)
				case "delegation.started":
					started++
					require.Equal(t, "material_check_expert", event.Payload["expert_id"])
				case "delegation.completed":
					finished++
					require.Equal(t, "completed", event.Payload["status"])
				}
			}
			if route == expert {
				require.Equal(t, 1, started)
			} else {
				require.Zero(t, started)
			}
			require.Equal(t, started, finished)
			audit(t, accepted.RootRunId)
		})
	}
}
