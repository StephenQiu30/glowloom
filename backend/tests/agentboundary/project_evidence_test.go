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
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// The scripted model must learn both version pins from Go and get a label for each
// original through the delegated reviewer's tools before it can deliver a finding.
func TestProjectEvidenceReview(t *testing.T) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	canvas := uuid.New()
	require.NoError(t, env.db.Exec("INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,'跨集审稿')", canvas, project).Error)
	for i, body := range []string{"行李箱的扣子是红色。", "行李箱的扣子是银色。"} {
		require.NoError(t, env.db.Exec("INSERT INTO canvas.node(id,document_id,node_type,title,x,y,config) VALUES(?,?,'text',?,0,0,jsonb_build_object('text',?::text))", uuid.New(), canvas, fmt.Sprintf("第%d集道具", i+1), body).Error)
	}
	var calls atomic.Int32
	var refs []evidence.Item
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var input modelInput
		if err := json.Unmarshal(raw, &input); err != nil {
			return domain.CallResult{}, err
		}
		reply := map[string]any{"output": "", "model_key": "boundary-fixture", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 5, "output_tokens": 2}}
		var requestedTool string
		call := func(name string, args any) {
			requestedTool = name
			reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("evidence-%d", calls.Load()), "name": name, "arguments": args}}
			reply["stop_reason"] = "tool_use"
		}
		latest := ""
		for _, m := range input.Messages {
			if m.Role == "tool" {
				if err := json.Unmarshal(m.Content, &latest); err != nil {
					return domain.CallResult{}, err
				}
			}
		}
		switch step := calls.Add(1); step {
		case 1:
			call("glowloom_search_project_evidence", map[string]any{"query": "行李箱", "kinds": []string{"canvas_node"}})
		case 2:
			var result evidence.Result
			if json.Unmarshal(input.toolResult(), &result) != nil || len(result.Items) != 2 {
				return domain.CallResult{}, fmt.Errorf("missing two current search results")
			}
			refs = result.Items
			call("glowloom_read_project_evidence", refs[0].Reference)
		case 3, 4:
			var result struct {
				Citation string
				Items    []evidence.Item
			}
			if json.Unmarshal([]byte(latest), &result) != nil || len(result.Items) != 1 || result.Items[0].Reference != refs[step-3].Reference || result.Citation != fmt.Sprintf("E%d", step-2) {
				return domain.CallResult{}, fmt.Errorf("missing original on read %d", step-2)
			}
			if step == 3 {
				call("glowloom_read_project_evidence", refs[1].Reference)
			} else {
				reply["output"] = `{"findings":[{"judgment":"contradicted","statement":"两集中行李箱扣子的颜色不同。","citations":["E1","E2"]}]}`
			}
		case 5, 6, 7:
			var selected bool
			for _, m := range input.Messages {
				if m.Role == "user" && strings.Contains(string(m.Content), refs[0].Version) && strings.Contains(string(m.Content), refs[0].Excerpt) {
					selected = true
				}
			}
			if !selected {
				return domain.CallResult{}, fmt.Errorf("pinned original missing")
			}
			reply["output"] = "原文已核实 [E1]"
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected model call %d", step)
		}
		if requestedTool != "" {
			found := false
			for _, tool := range input.Tools {
				found = found || tool.Name == requestedTool
			}
			if !found {
				t.Logf("assigned reviewer did not receive %s: %+v", requestedTool, input.Tools)
				return domain.CallResult{}, fmt.Errorf("review tool not visible")
			}
		}
		payload, err := json.Marshal(reply)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: payload}, err
	})
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	private := gin.New()
	boundary.BusinessHandler(businessToken).Register(private)
	registerChatFixture(private, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(private)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
	require.NoError(t, err)
	publicRouter := gin.New()
	group := publicRouter.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithCanvasAccess(boundary.CheckCanvas).WithRunEvidence(boundary.RunEvidenceCurrent).WithConversationInputs(fixtureInputs{scope: scope}).Register(group)
	agenthttp.RegisterSkillManagement(group, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(publicRouter)
	t.Cleanup(public.Close)
	client := public.Client()
	base := public.URL + "/api/projects/" + project.String() + "/agent"
	var catalog []domain.SkillVersion
	decode(t, requestJSON(t, client, http.MethodGet, base+"/skills", nil, nil, 200), &catalog)
	var digest string
	for _, s := range catalog {
		if s.BuiltinName == "project-evidence-review" {
			digest = s.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	run := func(manifest map[string]any, want string, home ...bool) (string, runtimeclient.RunSnapshot) {
		t.Helper()
		var session runtimeclient.SessionView
		params := map[string]any{"request_id": uuid.NewString(), "title": "项目审稿"}
		if len(home) == 0 || !home[0] {
			params["canvas_id"] = canvas
		}
		decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", params, nil, 201), &session)
		url := base + "/sessions/" + session.Id + "/runs"
		manifest["model_key"] = "boundary-fixture"
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, http.MethodPost, url, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("核对两集中行李箱扣子的颜色。"), "expected_execution_revision": 0, "manifest": manifest, "budget_micros": 1000000}, nil, 202), &accepted)
		url += "/" + accepted.RootRunId
		return url, waitState(t, client, url, want)
	}
	url, review := run(map[string]any{"skills": []any{}, "builtin_skills": []map[string]string{{"name": "project-evidence-review", "digest": digest}}}, "completed")
	require.Contains(t, fmt.Sprint(review.MessagesPage), "[E1] [E2]")
	var links []map[string]any
	for _, e := range review.Events {
		if e.EventType == "run.completed" {
			b, err := json.Marshal(e.Payload["project_evidence"])
			require.NoError(t, err)
			require.NoError(t, json.Unmarshal(b, &links))
		}
	}
	require.Len(t, links, 2)
	require.Equal(t, refs[0].Version, links[0]["version"])
	require.NotContains(t, links[0], "excerpt")
	for _, entry := range []string{"chat", "canvas", "short-drama"} {
		t.Run(entry, func(t *testing.T) {
			manifest := map[string]any{"project_evidence": refs[0].Reference}
			if entry == "short-drama" {
				manifest["studio_context"] = map[string]any{}
			}
			before := calls.Load()
			path, pinned := run(manifest, "completed", entry == "chat")
			require.Equal(t, before+1, calls.Load())
			require.Contains(t, fmt.Sprint(pinned.MessagesPage), "原文已核实")
			restored := readSnapshot(t, client, path)
			var completed int
			for _, event := range restored.Events {
				require.NotEqual(t, "delegation.started", event.EventType)
				if event.EventType == "run.completed" {
					completed++
					require.Contains(t, fmt.Sprint(event.Payload["project_evidence"]), refs[0].Version)
					observed := event.Payload["input_observation"].(map[string]any)
					require.Equal(t, true, observed["project"])
					require.NotContains(t, fmt.Sprint(observed), refs[0].Excerpt)
				}
			}
			require.Equal(t, 1, completed)
			var names []string
			require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool'", pinned.RootRunId).Scan(&names).Error)
			require.Equal(t, []string{"read_project_evidence"}, names)
		})
	}
	require.NoError(t, env.db.Exec("UPDATE canvas.node SET content_version=content_version+1,title='换版' WHERE id=?", refs[0].ID).Error)
	hidden := readSnapshot(t, client, url)
	require.NotNil(t, hidden.HistoryIncomplete)
	require.True(t, *hidden.HistoryIncomplete)
	require.Empty(t, hidden.MessagesPage.Items)
	require.Empty(t, hidden.Events)
	_, failed := run(map[string]any{"project_evidence": refs[0].Reference}, "failed")
	require.Contains(t, fmt.Sprint(failed.State.Failure), "domain_dependency_unavailable")
	require.EqualValues(t, 7, calls.Load())
}
