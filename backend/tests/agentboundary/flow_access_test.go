package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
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
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// Remove the creator from the team after the source entered Pi, before
// host delivery. The original grant and already-read content confer no write.
func TestFlowRechecksTeamAccessBeforeCanvasWrite(t *testing.T) {
	env, principal, scope := publicApprovalEnvironment(t)
	owner, actor := episodeEditors(t, env.db, scope.ProjectID, principal)
	scope.ActorID, scope.ScopeID = actor.ID, actor.ScopeID
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	store := pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)
	editor := canvasfixture.NewService(store)
	project := scope.ProjectID
	doc, err := editor.Create(t.Context(), owner, project, uuid.NewString(), canvas.CreateInput{Name: "车站短片"})
	require.NoError(t, err)
	text := "站牌后的那张纸条写着归途。"
	ref := canvasdomain.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "创作约束", Config: canvasdomain.NodeConfig{Text: &text}}
	_, err = editor.Edit(t.Context(), owner, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes([]canvasdomain.Node{ref})})
	require.NoError(t, err)
	before, err := store.LoadYjs(t.Context(), owner, doc.ID)
	require.NoError(t, err)
	var calls atomic.Int32
	var removed atomic.Bool
	boundary := agentwire.NewBoundary(db, func(ctx context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		if calls.Add(1) != 1 || !strings.Contains(string(raw), text) {
			return domain.CallResult{}, fmt.Errorf("unexpected authorized model call")
		}
		tx := env.db.WithContext(ctx).Exec("UPDATE workspace.team_member SET status='removed' WHERE user_id=? AND team_id=(SELECT team_id FROM workspace.creation_scope WHERE id=?)", actor.ID, actor.ScopeID)
		if tx.Error != nil {
			return domain.CallResult{}, fmt.Errorf("withdraw fixture access: %w", tx.Error)
		}
		if tx.RowsAffected != 1 {
			return domain.CallResult{}, fmt.Errorf("expected one membership change, got %d", tx.RowsAffected)
		}
		removed.Store(true)
		output := `{"reply":"已备好三镜。","cards":[{"kind":"shot","title":"站牌","text":"远景，纸条在站牌后。"},{"kind":"shot","title":"回身","text":"中景，阿禾停下。"},{"kind":"shot","title":"纸条","text":"近景，归途二字。"}]}`
		rawReply, _ := json.Marshal(gin.H{"output": output, "usage": gin.H{"input_tokens": 18, "output_tokens": 20}, "stop_reason": "stop", "model_key": "boundary-fixture"})
		return completed(string(rawReply), 0), nil
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t))
	start := restartableRuntime(t, env, actor, scope, boundary)
	client, base := start()
	var methods []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &methods)
	pin := map[string]string{}
	for _, method := range methods {
		pin[method.BuiltinName] = method.ResourceHash
	}
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, client, "POST", base+"/sessions", gin.H{"request_id": uuid.NewString(), "title": "原稿", "canvas_id": doc.ID}, nil, 201), &session)
	runs := "/sessions/" + session.Id + "/runs"
	source := gin.H{"canvas_id": doc.ID, "revision": fmt.Sprint(before.CommandDocument.Revision), "commit_seq": fmt.Sprint(before.CommitSeq)}
	nodes := []gin.H{
		{"id": "story", "title": "分镜", "task": "生成本场镜头", "after": []string{}, "skill": "drama-scene-shots", "digest": pin["drama-scene-shots"]},
	}
	spec := gin.H{"source": source, "nodes": nodes}
	manifest := gin.H{"model_key": "boundary-fixture", "creation_flow": spec,
		"canvas_references": gin.H{"canvas_id": doc.ID, "revision": source["revision"], "commit_seq": source["commit_seq"], "node_ids": []uuid.UUID{ref.ID}}}
	input := gin.H{"request_id": uuid.NewString(), "canvas_id": doc.ID, "expected_execution_revision": 0, "input": boundaryDraft("将三张分镜草稿写入画布"), "budget_micros": 1000000, "manifest": manifest}
	var run runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", base+runs, input, nil, 202), &run)
	path := runs + "/" + run.RootRunId
	require.Eventually(t, func() bool {
		var status string
		return env.db.Raw("SELECT status FROM agent.service_runs WHERE id=?", run.RootRunId).Scan(&status).Error == nil && status == "failed"
	}, 16*time.Second, 50*time.Millisecond)
	require.True(t, removed.Load())
	var failure struct{ Kind, Problem string }
	require.NoError(t, env.db.Raw("SELECT payload->'input_issue'->>'kind' AS kind,payload->'input_issue'->>'problem' AS problem FROM agent.service_run_events WHERE run_id=? AND event_type='run.failed'", run.RootRunId).Scan(&failure).Error)
	require.Equal(t, "destination", failure.Kind)
	require.Equal(t, "denied", failure.Problem)
	require.EqualValues(t, 1, calls.Load())
	var actions []string
	require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool' ORDER BY name", run.RootRunId).Scan(&actions).Error)
	require.Equal(t, []string{"canvas_selection_read"}, actions)
	var orders int64
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run.RootRunId).Scan(&orders).Error)
	require.Zero(t, orders)
	current, err := store.LoadYjs(t.Context(), owner, doc.ID)
	require.NoError(t, err)
	require.Equal(t, before.CommitSeq, current.CommitSeq)
	require.Equal(t, before.Document.Nodes, current.Document.Nodes)
	for _, url := range []string{base + path, base + path + "/events"} {
		body := requestJSON(t, client, "GET", url, nil, nil, 404)
		require.NotContains(t, string(body), text)
	}
}
