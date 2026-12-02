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
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/storagefixture"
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
		if strings.Contains(string(raw), "只返回新景别") {
			return completed(`{"output":"近景","usage":{"input_tokens":4,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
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
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithShotVideo(boundary.PrepareShotVideo).WithShotFields(boundary.ShotFieldDecision).WithCanvasAccess(boundary.CheckCanvas).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
	agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
	storageConfig := storagefixture.Configuration(t, sceneStorageEndpoint, sceneStorageBucket)
	storageConfig.Profiles[sceneStorageProfile] = storageConfig.Profiles[storageConfig.DefaultWriteProfile]
	delete(storageConfig.Profiles, storageConfig.DefaultWriteProfile)
	storageConfig.DefaultWriteProfile = sceneStorageProfile
	storage, err := objectstorage.OpenProfiles(storageConfig)
	require.NoError(t, err)
	t.Cleanup(storage.Close)
	(aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Objects: storage, Provider: admissionOnlyProvider{t}}}).RegisterCreation(api)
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
		if method == "canvas-shot-field" {
			body["manifest"].(map[string]any)["shot_field"] = "framing"
		}
		if method != "canvas-selection-review" && method != "canvas-shot-field" {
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
	retry := submit("drama-scene-shots", first.RootRunId, "completed")
	reused := delivery(retry)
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
	ownerStore := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	second := uuid.MustParse(nodes[1].(map[string]any)["node_id"].(string))
	require.NotEmpty(t, nodes[1].(map[string]any)["shot_id"])
	currentSelection := func() {
		state, err := ownerStore.LoadYjs(t.Context(), actor, doc.ID)
		require.NoError(t, err)
		selection = map[string]any{"canvas_id": doc.ID, "revision": fmt.Sprint(state.CommandDocument.Revision), "commit_seq": fmt.Sprint(state.CommitSeq), "node_ids": []uuid.UUID{second}}
	}
	proposal := func() string {
		currentSelection()
		s := submit("canvas-shot-field", "", "completed")
		for _, event := range s.Events {
			if v, ok := event.Payload["shot_field_proposal"].(map[string]any); ok {
				return endpoint + "/" + s.RootRunId + "/shot-fields/" + v["id"].(string)
			}
		}
		t.Fatal("missing shot field proposal")
		return ""
	}
	edit := canvasfixture.NewEditService(ownerStore)
	readConfig := func(id uuid.UUID) json.RawMessage {
		var n struct{ Config json.RawMessage }
		require.NoError(t, env.db.Raw("SELECT config FROM canvas.node WHERE document_id=? AND id=?", doc.ID, id).Scan(&n).Error)
		return n.Config
	}
	left, right := uuid.MustParse(nodes[0].(map[string]any)["node_id"].(string)), uuid.MustParse(nodes[2].(map[string]any)["node_id"].(string))
	originalLeft, originalRight := readConfig(left), readConfig(right)
	authorEdit := func(text string) {
		op := canvasfixture.Field(second, []string{"config", "text_content"}, map[string]string{"text": text})
		present := true
		op.ExpectedExists, op.Expected = &present, readConfig(second)
		_, err := edit.Edit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: []canvasdomain.Operation{op}})
		require.NoError(t, err)
	}
	url := proposal()
	authorEdit("景别：待补充\n对白：别忘了这张票。")
	var receipt, replay map[string]any
	decode(t, requestJSON(t, client, "POST", url, map[string]string{"decision": "adopted"}, nil, 200), &receipt)
	decode(t, requestJSON(t, client, "POST", url, map[string]string{"decision": "adopted"}, nil, 200), &replay)
	require.Equal(t, receipt, replay)
	require.Equal(t, "adopted", receipt["status"])
	config := string(readConfig(second))
	require.Contains(t, config, "近景")
	require.Contains(t, config, "别忘了这张票")
	require.JSONEq(t, string(originalLeft), string(readConfig(left)))
	require.JSONEq(t, string(originalRight), string(readConfig(right)))
	authorEdit("景别：全景\n对白：别忘了这张票。")
	conflict := proposal()
	authorEdit("景别：远景\n对白：别忘了这张票。")
	requestJSON(t, client, "POST", conflict, map[string]string{"decision": "adopted"}, nil, 409)
	decode(t, requestJSON(t, client, "POST", conflict, map[string]string{"decision": "discarded"}, nil, 200), &replay)
	require.Equal(t, "discarded", replay["status"])
	require.Contains(t, string(readConfig(second)), "远景")
	requestJSON(t, client, "POST", conflict, map[string]string{"decision": "adopted"}, nil, 409)
	var saved map[string]any
	decode(t, requestJSON(t, client, "GET", url, nil, nil, 200), &saved)
	require.Equal(t, receipt, saved)

	// A video draft snapshots the author's current text, reopens the same node,
	// and cannot be constructed from another run's node or an asset card.
	videoPath := endpoint + "/" + first.RootRunId + "/shot-drafts/" + second.String() + "/video"
	var video, reopened map[string]string
	decode(t, requestJSON(t, client, "POST", videoPath, nil, nil, 200), &video)
	videoID := uuid.MustParse(video["video_node_id"])
	require.Equal(t, doc.ID.String(), video["canvas_id"])
	require.Equal(t, nodes[1].(map[string]any)["shot_id"], video["shot_id"])
	require.Equal(t, second.String(), video["source_node_id"])
	originalVideo := string(readConfig(videoID))
	require.Contains(t, originalVideo, "远景")
	require.Contains(t, originalVideo, "别忘了这张票")
	require.NotContains(t, originalVideo, "隔壁场的秘密")
	var edges int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM canvas.edge WHERE document_id=? AND source_node_id=? AND target_node_id=? AND NOT is_delete", doc.ID, second, videoID).Scan(&edges).Error)
	require.EqualValues(t, 1, edges)
	authorEdit("景别：大全景\n对白：再见。")
	decode(t, requestJSON(t, client, "POST", videoPath, nil, nil, 200), &reopened)
	require.Equal(t, video, reopened)
	require.JSONEq(t, originalVideo, string(readConfig(videoID)))
	prop := asset["nodes"].([]any)[0].(map[string]any)["node_id"].(string)
	requestJSON(t, client, "POST", endpoint+"/"+first.RootRunId+"/shot-drafts/"+prop+"/video", nil, nil, 404)
	requestJSON(t, client, "POST", endpoint+"/"+selected.RootRunId+"/shot-drafts/"+second.String()+"/video", nil, nil, 404)
	var counts struct{ Nodes, Quotes, Requests int64 }
	require.NoError(t, env.db.Raw(`SELECT (SELECT count(*) FROM canvas.node WHERE document_id=? AND NOT is_delete) nodes,(SELECT count(*) FROM ai.creation WHERE project_id=?) quotes,(SELECT count(*) FROM ai.request WHERE project_id=?) requests`, doc.ID, project, project).Scan(&counts).Error)
	require.EqualValues(t, 5, counts.Nodes)
	require.Zero(t, counts.Quotes)
	require.Zero(t, counts.Requests)

	// The normal canvas editor saves the model group before asking the Go
	// gateway for a quote. No provider or billing system outside this DB is used.
	billing, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	model := gatewayfixture.VideoBillingModel(t, billing)
	choice := canvasfixture.Field(videoID, []string{"config", "draft", "composer", "model"}, map[string]any{"modelVersion": model.ID.String(), "mode": "text2video", "params": map[string]int{"duration": 4}})
	present := true
	choice.ExpectedExists, choice.Expected = &present, json.RawMessage(`{"modelVersion":null,"mode":null,"params":{}}`)
	_, err = edit.Edit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: []canvasdomain.Operation{choice}})
	require.NoError(t, err)
	state, err := ownerStore.LoadYjs(t.Context(), actor, doc.ID)
	require.NoError(t, err)
	var source prompt.InputSource
	for _, target := range state.CommandDocument.Nodes {
		if target.ID == videoID {
			source = prompt.InputSource{Kind: "canvas_input", CanvasID: doc.ID, NodeID: videoID, CanvasRevision: state.CommandDocument.Revision, InputRevision: target.InputRevision}
		}
	}
	require.True(t, source.Valid())
	// The retried Agent run owns the same write receipt and author-edited video.
	decode(t, requestJSON(t, client, "POST", endpoint+"/"+retry.RootRunId+"/shot-drafts/"+second.String()+"/video", nil, nil, 200), &reopened)
	require.Equal(t, video, reopened)
	require.Contains(t, string(readConfig(videoID)), model.ID.String())
	quoteRequest := map[string]any{"input_source": source, "expected_submission_epoch": 0, "force_regenerate": false}
	var quote operationhttp.QuoteResponse
	decode(t, requestJSON(t, client, "POST", public.URL+"/api/projects/"+project.String()+"/free-operations", quoteRequest, map[string]string{"Idempotency-Key": uuid.NewString()}, 201), &quote)
	require.Contains(t, quote.FinalPrompt, "远景")
	require.Contains(t, quote.FinalPrompt, "别忘了这张票")
	require.NotNil(t, quote.ConfirmKey)
	require.True(t, quote.Confirmable)
	require.Positive(t, quote.QuoteMicros)
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE project_id=?", project).Scan(&counts.Requests).Error)
	require.Zero(t, counts.Requests)
	confirmURL := public.URL + "/api/operations/" + quote.OperationID.String() + "/confirm"
	for range 2 {
		requestJSON(t, client, "POST", confirmURL, map[string]any{"project_id": project}, map[string]string{"Idempotency-Key": quote.ConfirmKey.String()}, 200)
	}
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request r JOIN ai.hold h ON h.request_id=r.id JOIN ai.job j ON j.request_id=r.id WHERE r.project_id=? AND r.id=?", project, quote.OperationID).Scan(&counts.Requests).Error)
	require.EqualValues(t, 1, counts.Requests)
}
