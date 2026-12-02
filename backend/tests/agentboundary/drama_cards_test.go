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

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

// Exercises the distributed catalog, public admission, Pi, MCP and a real short-drama Yjs document.
func TestPublicShippedSceneCards(t *testing.T) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	canvases := canvas.NewService(pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess))
	doc, err := canvases.Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "站台告别", Kind: "short_drama"})
	require.NoError(t, err)
	objects, excerpt := sceneSource(t, db, env.db, actor, project)
	var attempt, reviews atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, scope domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var model modelInput
		if err := json.Unmarshal(raw, &model); err != nil {
			return domain.CallResult{}, err
		}
		for _, tool := range model.Tools {
			if strings.HasPrefix(tool.Name, "glowloom_") || strings.HasPrefix(tool.Name, "delegate_") {
				return domain.CallResult{}, fmt.Errorf("unexpected model tool %s", tool.Name)
			}
		}
		if scope.CanvasID == nil || *scope.CanvasID != doc.ID {
			return domain.CallResult{}, fmt.Errorf("wrong destination")
		}
		if strings.Contains(string(raw), "本轮选择的画布节点") {
			if !strings.Contains(string(raw), "递票-1") || !strings.Contains(string(raw), "阿禾递出红车票") || strings.Contains(string(raw), "站台-1") || strings.Contains(string(raw), "离站-1") {
				return domain.CallResult{}, fmt.Errorf("model received wrong selection")
			}
			reviews.Add(1)
			return completed(`{"output":"第二镜递票的动作清晰。","usage":{"input_tokens":4,"output_tokens":2},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		if !strings.Contains(string(raw), "玻璃窗反光") || strings.Contains(string(raw), "隔壁场的秘密") {
			return domain.CallResult{}, fmt.Errorf("model missing verified range or received unselected text")
		}
		kind := "shot"
		titles := []string{"站台", "递票", "离站"}
		if strings.Contains(string(raw), "同一主体去重") {
			kind = "prop"
			titles = []string{"红车票"}
		}
		n := attempt.Add(1)
		if n == 3 {
			titles = titles[:1]
		}
		var cards []map[string]string
		for _, title := range titles {
			cards = append(cards, map[string]string{"title": fmt.Sprintf("%s-%d", title, n), "kind": kind, "text": "阿禾递出红车票。原文：站台告别。"})
		}
		content, _ := json.Marshal(map[string]any{"reply": "已整理本场", "cards": cards})
		response, err := json.Marshal(map[string]any{"output": string(content), "usage": map[string]int{"input_tokens": 4, "output_tokens": 4}, "stop_reason": "stop", "model_key": "boundary-fixture"})
		return completed(string(response), 0), err
	}).WithSourceObjects(objects).WithCanvasRuntime(canvasfixture.RuntimeClient(t))
	businessKey, runtimeKey := uuid.NewString(), uuid.NewString()
	bridge := gin.New()
	boundary.BusinessHandler(businessKey).Register(bridge)
	business := httptest.NewServer(bridge)
	defer business.Close()
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeKey, businessKey), runtimeKey)
	require.NoError(t, err)
	router := gin.New()
	api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithCanvasAccess(boundary.CheckCanvas).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
	agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(router)
	defer public.Close()
	client := public.Client()
	base := public.URL + "/api/projects/" + project.String() + "/agent"
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, http.StatusOK), &skills)
	pins := map[string]map[string]string{}
	for _, s := range skills {
		pins[s.BuiltinName] = map[string]string{"name": s.BuiltinName, "digest": s.ResourceHash}
	}
	require.Contains(t, pins, "drama-scene-shots")
	require.Contains(t, pins, "drama-scene-assets")
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", map[string]any{"request_id": uuid.NewString(), "title": "站台告别", "canvas_id": doc.ID}, nil, http.StatusCreated), &session)
	endpoint := base + "/sessions/" + session.Id + "/runs"
	var revision int64
	var originalManifest map[string]interface{}
	var selection map[string]any
	submit := func(method, retry, status string) runtimeclient.RunSnapshot {
		body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": revision, "canvas_id": doc.ID, "input": boundaryDraft("站台告别。阿禾递出红车票，列车离站。"), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{pins[method]}}}
		if method != "canvas-selection-review" {
			body["manifest"].(map[string]any)["script_excerpt"] = excerpt
		}
		if selection != nil {
			body["manifest"].(map[string]any)["canvas_selection"] = selection
		}
		if retry != "" {
			body["retry_of_run_id"] = retry
			body["manifest"] = originalManifest
		}
		t.Logf("submit %s expected revision %d retry %s", method, revision, retry)
		var run runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, "POST", endpoint, body, nil, http.StatusAccepted), &run)
		s := waitState(t, client, endpoint+"/"+run.RootRunId, status)
		revision = s.State.ExecutionRevision
		originalManifest = s.Manifest
		return s
	}
	delivery := func(s runtimeclient.RunSnapshot) map[string]any {
		for _, e := range s.Events {
			if d, ok := e.Payload["canvas_draft"].(map[string]any); ok {
				return d
			}
		}
		t.Fatalf("missing public receipt in %v", s.Events)
		return nil
	}
	first := submit("drama-scene-shots", "", "completed")
	written := delivery(first)
	require.Equal(t, "written", written["status"])
	require.Equal(t, doc.ID.String(), written["canvas_id"])
	require.NotEmpty(t, written["content_revision"])
	require.EqualValues(t, excerpt["version_id"].(uuid.UUID).String(), written["source"].(map[string]any)["version_id"])
	nodes, ok := written["nodes"].([]any)
	require.True(t, ok)
	require.Len(t, nodes, 3)
	for i, value := range nodes {
		item := value.(map[string]any)
		var title string
		require.NoError(t, env.db.Raw("SELECT title FROM canvas.node WHERE document_id=? AND id=? AND NOT is_delete", doc.ID, item["node_id"]).Scan(&title).Error)
		require.Contains(t, title, item["title"])
		require.EqualValues(t, i, item["position"])
	}
	reused := delivery(submit("drama-scene-shots", first.RootRunId, "completed"))
	require.Equal(t, "reused", reused["status"])
	require.Equal(t, nodes, reused["nodes"])
	require.Equal(t, written["content_revision"], reused["content_revision"])
	submit("drama-scene-shots", "", "failed")
	asset := delivery(submit("drama-scene-assets", "", "completed"))
	require.Len(t, asset["nodes"], 1)
	var count int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM canvas.node WHERE document_id=? AND NOT is_delete", doc.ID).Scan(&count).Error)
	require.EqualValues(t, 4, count)
	selection = map[string]any{"canvas_id": doc.ID, "revision": asset["content_revision"], "commit_seq": asset["commit_seq"], "node_ids": []any{nodes[1].(map[string]any)["node_id"]}}
	selected := submit("canvas-selection-review", "", "completed")
	require.Contains(t, fmt.Sprint(selected.MessagesPage), "第二镜递票")
	selection["revision"] = written["content_revision"]
	submit("canvas-selection-review", "", "failed")
	require.EqualValues(t, 1, reviews.Load())
}
