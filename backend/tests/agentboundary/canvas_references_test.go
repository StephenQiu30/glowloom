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
	boundary := agentwire.NewBoundary(db, func(_ context.Context, scope domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		calls.Add(1)
		var model modelInput
		if err := json.Unmarshal(raw, &model); err != nil {
			return domain.CallResult{}, err
		}
		var includesReference, includesSkill bool
		for _, message := range model.Messages {
			body := string(message.Content)
			if strings.Contains(body, otherText) {
				return domain.CallResult{}, fmt.Errorf("unselected node text reached model")
			}
			if message.Role == "user" && strings.Contains(body, goal) && strings.Contains(body, selectedText) {
				includesReference = true
			}
			includesSkill = includesSkill || strings.Contains(body, "每个问题引用触发它的短句")
		}
		if scope.CanvasID == nil || *scope.CanvasID != current || !includesReference || !includesSkill {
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
			} else {
				require.Contains(t, fmt.Sprint(result.MessagesPage), "请确认铜铃出现在哪个镜头。")
			}
		})
	}
	require.EqualValues(t, 1, calls.Load())
}
