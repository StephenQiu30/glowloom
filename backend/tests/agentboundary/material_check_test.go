package agentboundary_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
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
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestPublicMaterialExpertReadsCanvasWithoutWriting(t *testing.T) {
	for _, fromCatalog := range []bool{false, true} {
		name := "explicit"
		if fromCatalog {
			name = "project_catalog"
		}
		t.Run(name, func(t *testing.T) { testMaterialExpert(t, fromCatalog) })
	}
}

func testMaterialExpert(t *testing.T, fromCatalog bool) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	canvases := canvas.NewService(pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess))
	created, err := canvases.Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "素材交接-" + uuid.NewString()})
	require.NoError(t, err)
	before, err := canvases.Get(t.Context(), actor, created.ID)
	require.NoError(t, err)

	// Only the model is scripted. Its response must obtain the random canvas name
	// from the expert tool message, then pass that evidence back through delegation.
	const delegate, read = "delegate_material_check_expert", "glowloom_canvas_get"
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, scope domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		if scope.CanvasID == nil || *scope.CanvasID != before.ID {
			return domain.CallResult{}, fmt.Errorf("incorrect canvas scope")
		}
		var input modelInput
		if err := json.Unmarshal(raw, &input); err != nil {
			return domain.CallResult{}, err
		}
		var names []string
		for _, tool := range input.Tools {
			if tool.Name != "skill_read" && tool.Name != "skill_activate" {
				names = append(names, tool.Name)
			}
		}
		producer := slices.Contains(names, delegate)
		var toolText, visibleCanvas string
		for _, message := range input.Messages {
			// The model must be able to learn the binding from its own messages.
			if at := bytes.Index(message.Content, []byte(before.ID.String())); at >= 0 {
				visibleCanvas = string(message.Content[at : at+len(before.ID.String())])
			}
			if message.Role == "tool" {
				if err := json.Unmarshal(message.Content, &toolText); err != nil {
					return domain.CallResult{}, err
				}
			}
		}
		step := calls.Add(1)
		reply := map[string]any{
			"output": "", "model_key": "boundary-fixture", "stop_reason": "stop",
			"usage": map[string]int{"input_tokens": 4, "output_tokens": 2},
		}
		switch {
		case step == 1 && producer && toolText == "" && visibleCanvas != "":
			reply["tool_calls"] = []any{map[string]any{
				"id": "material-delegate", "name": delegate,
				"arguments": map[string]string{"task": "从当前授权画布读回素材清单名称，并注明来源。画布编号 " + visibleCanvas},
			}}
			reply["stop_reason"] = "tool_use"
		case step == 2 && !producer && slices.Equal(names, []string{read}) && toolText == "" && visibleCanvas != "":
			reply["tool_calls"] = []any{map[string]any{
				"id": "material-read", "name": read, "arguments": map[string]string{"canvas_id": visibleCanvas},
			}}
			reply["stop_reason"] = "tool_use"
		case step == 3 && !producer:
			var evidence struct {
				ID       uuid.UUID
				Name     string
				Revision int64
			}
			if err := json.Unmarshal([]byte(toolText), &evidence); err != nil || evidence.ID != before.ID || evidence.Name != before.Name || evidence.Revision != before.Revision {
				return domain.CallResult{}, fmt.Errorf("expert did not receive expected canvas evidence: %q", toolText)
			}
			reply["output"] = "画布核查凭据：" + evidence.Name
		case step == 4 && producer && toolText == "画布核查凭据："+before.Name:
			reply["output"] = "已核查。" + toolText
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected turn %d tools=%v evidence=%q", step, names, toolText)
		}
		payload, err := json.Marshal(reply)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: payload}, err
	})
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	router := gin.New()
	boundary.BusinessHandler(businessToken).Register(router)
	business := httptest.NewServer(router)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
	require.NoError(t, err)
	publicRouter := gin.New()
	other, _ := agentfixture.CreationProject(t, env.db)
	group := publicRouter.Group("/api", func(c *gin.Context) {
		if c.GetHeader("X-Fixture-Actor") == "other" {
			c.Set("principal", other)
			return
		}
		c.Set("principal", actor)
	})
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).
		WithCanvasAccess(boundary.CheckCanvas).
		WithConversationInputs(fixtureInputs{scope: scope}).Register(group)
	agenthttp.RegisterSkillManagement(group, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(publicRouter)
	t.Cleanup(public.Close)
	client := public.Client()
	sessions := public.URL + "/api/projects/" + project.String() + "/agent/sessions"
	var session runtimeclient.SessionView
	create := map[string]any{"request_id": uuid.NewString(), "title": "素材核查", "canvas_id": before.ID}
	decode(t, requestJSON(t, client, http.MethodPost, sessions, create, nil, http.StatusCreated), &session)
	pin := map[string]string{"id": "material-check", "version": "1.0.0"}
	manifest := map[string]any{"model_key": "boundary-fixture", "domain_package": pin}
	var expertDigest string
	if fromCatalog {
		var catalog []domain.SkillVersion
		endpoint := public.URL + "/api/projects/" + project.String() + "/agent/skills"
		requestJSON(t, client, http.MethodGet, endpoint, nil, map[string]string{"X-Fixture-Actor": "other"}, http.StatusNotFound)
		decode(t, requestJSON(t, client, http.MethodGet, endpoint, nil, nil, http.StatusOK), &catalog)
		for _, entry := range catalog {
			if entry.BuiltinName == pin["id"] {
				require.Equal(t, "continuity_reviewer", entry.Role)
				require.Equal(t, pin["version"], entry.Version)
				expertDigest = entry.ResourceHash
			}
		}
		require.Len(t, expertDigest, 64)
		manifest = map[string]any{"model_key": "boundary-fixture", "skills": []any{}, "builtin_skills": []map[string]string{{"name": pin["id"], "digest": expertDigest}}}
	}
	body := map[string]any{
		"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": before.ID,
		"input": boundaryDraft("请委派素材专家核查当前画布名称并注明来源。"), "budget_micros": 1000000,
		"manifest": manifest,
	}
	runs := sessions + "/" + session.Id + "/runs"
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, body, nil, http.StatusAccepted), &run)
	snapshot := waitState(t, client, runs+"/"+run.RootRunId, "completed")
	require.EqualValues(t, 4, calls.Load())
	require.Contains(t, fmt.Sprint(snapshot.MessagesPage), "已核查。画布核查凭据："+before.Name)
	if fromCatalog {
		require.Contains(t, fmt.Sprint(snapshot.Manifest["builtin_skills"]), expertDigest)
	} else {
		require.Subset(t, snapshot.Manifest["domain_package"], map[string]any{"id": pin["id"], "version": pin["version"]})
	}
	type receipt struct{ Name, Status string }
	var receipts []receipt
	require.NoError(t, env.db.Table("agent_business.call_receipt").Select("name, status").
		Where("root_run_id = ? AND kind = ?", run.RootRunId, "tool").Scan(&receipts).Error)
	require.Equal(t, []receipt{{Name: "canvas_get", Status: "completed"}}, receipts)
	after, err := canvases.Get(t.Context(), actor, before.ID)
	require.NoError(t, err)
	require.Equal(t, before, after)
}
