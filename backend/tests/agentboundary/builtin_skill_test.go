package agentboundary_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestPublicBuiltinSkillUsesPrivateCanvasAndPinnedRuntime(t *testing.T) {
	// The storyboard skill ships with the Agent. Supply the two optional legacy packages.
	skillDir := t.TempDir()
	for name, kinds := range map[string]string{"episode-script-analysis": "script", "chapter-asset-extraction": "character,scene,prop"} {
		directory := filepath.Join(skillDir, name)
		require.NoError(t, os.Mkdir(directory, 0700))
		body := fmt.Sprintf("---\nname: %s\ndescription: Boundary fixture for editable canvas drafts.\ncatalog-title: %s\nallowed-tools: script_workspace\nmetadata:\n  glowloom.delivery_kinds: '%s'\n---\n关键事实带有出处。请按用户要求准备画布草稿。\n", name, name, kinds)
		require.NoError(t, os.WriteFile(filepath.Join(directory, "SKILL.md"), []byte(body), 0600))
	}
	t.Setenv("GLOWLOOM_AGENT_SKILLS_DIRS", skillDir)
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	other, _ := agentfixture.CreationProject(t, env.db)
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	var modelCalls, methodCalls atomic.Int32
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, got domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		if got.CanvasID != nil && bytes.Contains(raw, []byte("每个问题引用触发它的短句")) {
			var model modelInput
			if err := json.Unmarshal(raw, &model); err != nil {
				return domain.CallResult{}, err
			}
			for _, message := range model.Messages {
				if bytes.Contains(message.Content, []byte(got.CanvasID.String())) {
					return domain.CallResult{}, fmt.Errorf("text-only method received the bound canvas ID")
				}
			}
			for _, tool := range model.Tools {
				if tool.Name == "delegate" || strings.HasPrefix(tool.Name, "glowloom_") {
					return domain.CallResult{}, fmt.Errorf("unexpected project tool in text-only method: %s", tool.Name)
				}
			}
			methodCalls.Add(1)
			return completed(`{"output":"请确认成片时长。","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		if got.CanvasID == nil || !bytes.Contains(raw, []byte("关键事实带有出处")) {
			return domain.CallResult{}, fmt.Errorf("bound canvas and selected script instructions required")
		}
		var model modelInput
		if err := json.Unmarshal(raw, &model); err != nil {
			return domain.CallResult{}, err
		}
		var scriptTool bool
		for _, tool := range model.Tools {
			name := strings.TrimPrefix(tool.Name, "glowloom_")
			if name == "operation_propose" || name == "operation_confirm" || name == "canvas_commands" || name == "canvas_append_drafts" {
				return domain.CallResult{}, fmt.Errorf("unexpected selected Skill tool %s", name)
			}
			scriptTool = scriptTool || name == "script_workspace"
		}
		if !scriptTool {
			return domain.CallResult{}, fmt.Errorf("project script tool missing")
		}
		attempt := modelCalls.Add(1)
		cards := []map[string]string{
			{"kind": "script", "title": "第一集第一场", "text": fmt.Sprintf("第%d次提案。阿渡把铜铃留在书房。", attempt)},
			{"kind": "character", "title": "阿渡", "text": "人物。第一集第一场。"},
			{"kind": "scene", "title": "书房", "text": "场景。第一集第一场。"},
			{"kind": "prop", "title": "铜铃", "text": "道具。第一集第一场。"},
			{"kind": "shot", "title": "第一镜", "text": "近景。阿渡把铜铃放在桌上。"},
		}
		reply, err := json.Marshal(map[string]any{"reply": "第一集第一场。阿渡把铜铃留在书房。", "cards": cards})
		if err != nil {
			return domain.CallResult{}, err
		}
		result, err := json.Marshal(map[string]any{
			"output": string(reply), "usage": map[string]int{"input_tokens": 6, "output_tokens": 3},
			"stop_reason": "stop", "model_key": "boundary-fixture",
		})
		return completed(string(result), 0), err
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t))

	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	businessRouter := gin.New()
	boundary.BusinessHandler(businessToken).Register(businessRouter)
	registerChatFixture(businessRouter, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(businessRouter)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
	require.NoError(t, err)
	publicRouter := gin.New()
	api := publicRouter.Group("/api", func(c *gin.Context) {
		principal := actor
		if c.GetHeader("X-Fixture-Actor") == "other" {
			principal = other
		}
		c.Set("principal", principal)
	})
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).
		WithCanvasAccess(boundary.CheckCanvas).
		WithPrivateCanvas(boundary.CreatePersonalCanvas).
		WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
	agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(publicRouter)
	t.Cleanup(public.Close)
	client := public.Client()
	base := public.URL + "/api/projects/" + project.String() + "/agent"
	var skills []domain.SkillVersion
	decode(t, requestJSON(t, client, http.MethodGet, base+"/skills", nil, nil, http.StatusOK), &skills)
	var pins []map[string]string
	var methodPin map[string]string
	for _, skill := range skills {
		switch skill.BuiltinName {
		case "proposal-questions":
			require.Len(t, skill.ResourceHash, 64)
			methodPin = map[string]string{"name": skill.BuiltinName, "digest": skill.ResourceHash}
		case "episode-script-analysis", "chapter-asset-extraction", "short-drama-storyboard":
			require.Len(t, skill.ResourceHash, 64)
			pins = append(pins, map[string]string{"name": skill.BuiltinName, "digest": skill.ResourceHash})
		}
	}
	require.Len(t, pins, 3)
	require.NotNil(t, methodPin)

	create := map[string]any{"request_id": uuid.NewString(), "title": "解析第一集", "create_private_canvas": true}
	var session, replay runtimeclient.SessionView
	decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", create, nil, http.StatusCreated), &session)
	decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", create, nil, http.StatusCreated), &replay)
	require.NotNil(t, session.CanvasId)
	require.Equal(t, session.CanvasId, replay.CanvasId)
	require.Equal(t, session.Id, replay.Id)

	endpoint := base + "/sessions/" + session.Id
	requestJSON(t, client, http.MethodGet, endpoint, nil, map[string]string{"X-Fixture-Actor": "other"}, http.StatusNotFound)
	body := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": session.CanvasId, "input": boundaryDraft("第一集第一场。阿渡把铜铃留在书房。"), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": pins}}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, endpoint+"/runs", body, nil, http.StatusAccepted), &run)
	snapshot := waitState(t, client, endpoint+"/runs/"+run.RootRunId, "completed")
	require.Contains(t, fmt.Sprint(snapshot.Manifest["builtin_skills"]), pins[0]["digest"])
	require.Contains(t, fmt.Sprint(snapshot.MessagesPage), "阿渡把铜铃留在书房")
	require.Contains(t, fmt.Sprint(snapshot.MessagesPage), "草稿已写入画布")

	type node struct {
		ID          uuid.UUID
		Title, Text string
		Config      json.RawMessage
	}
	canvasID := uuid.MustParse(*session.CanvasId)
	readNodes := func() []node {
		var nodes []node
		require.NoError(t, env.db.Raw(`SELECT id,title,config,config#>>'{rich_text,content,content,0,content,0,text}' text FROM canvas.node WHERE document_id=? AND NOT is_delete ORDER BY title`, canvasID).Scan(&nodes).Error)
		return nodes
	}
	original := readNodes()
	require.Len(t, original, 5)
	var script node
	var titles []string
	for _, card := range original {
		titles = append(titles, card.Title)
		if card.Title == "阿渡" || card.Title == "书房" || card.Title == "铜铃" {
			var config canvasdomain.NodeConfig
			require.NoError(t, json.Unmarshal(card.Config, &config))
			require.NotNil(t, config.Draft)
			require.NotNil(t, config.Draft.Composer)
			compiled, err := config.Draft.Composer.Compile()
			require.NoError(t, err)
			require.NotEmpty(t, compiled.Prompt)
		}
		if strings.HasPrefix(card.Title, "剧本解析") {
			script = card
		}
	}
	require.ElementsMatch(t, []string{"剧本解析 · 第一集第一场", "阿渡", "书房", "铜铃", "分镜 · 第一镜"}, titles)
	require.NotEqual(t, uuid.Nil, script.ID)
	edit := canvasfixture.NewEditService(pgcanvas.NewScopedStore(env.db, nil, mediawire.NewWorkerCanvasProjectAccess))
	change := canvasfixture.Field(script.ID, []string{"config", "text_content"}, map[string]string{"text": "创作者手改：铜铃改放桌下。"})
	present := true
	change.ExpectedExists, change.Expected = &present, script.Config
	_, err = edit.Edit(t.Context(), actor, canvasID, uuid.NewString(), canvasfixture.EditInput{
		Operations: []canvasdomain.Operation{change},
	})
	require.NoError(t, err)

	retry := cloneMap(body)
	retry["request_id"], retry["retry_of_run_id"] = uuid.NewString(), run.RootRunId
	retry["expected_execution_revision"], retry["manifest"] = snapshot.State.ExecutionRevision, snapshot.Manifest
	decode(t, requestJSON(t, client, http.MethodPost, endpoint+"/runs", retry, nil, http.StatusAccepted), &run)
	replayed := waitState(t, client, endpoint+"/runs/"+run.RootRunId, "completed")
	require.Contains(t, fmt.Sprint(replayed.MessagesPage), "已保留这轮原有的画布草稿")
	require.EqualValues(t, 2, modelCalls.Load())
	after := readNodes()
	require.Len(t, after, 5)
	for i := range after {
		require.Equal(t, original[i].ID, after[i].ID)
		if after[i].ID == script.ID {
			require.Equal(t, "创作者手改：铜铃改放桌下。", after[i].Text)
		}
	}
	// A shipped text-only domain is selectable through the same public API.
	method := cloneMap(body)
	method["request_id"], method["expected_execution_revision"] = uuid.NewString(), replayed.State.ExecutionRevision
	method["manifest"] = map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{methodPin}}
	method["input"] = boundaryDraft("请从本轮广告提案列出待确认的问题。")
	decode(t, requestJSON(t, client, http.MethodPost, endpoint+"/runs", method, nil, http.StatusAccepted), &run)
	checked := waitState(t, client, endpoint+"/runs/"+run.RootRunId, "completed")
	require.Contains(t, fmt.Sprint(checked.Manifest["builtin_skills"]), methodPin["digest"])
	require.Contains(t, fmt.Sprint(checked.MessagesPage), "请确认成片时长")
	require.EqualValues(t, 1, methodCalls.Load())
	require.Equal(t, after, readNodes())
}
