//go:build browserqa

package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	gatewaywire "github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	prompthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/http"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	subjecthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/adapter/http"
	subjectapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// The only model is a loopback provider. The UI creates its own private canvas,
// session and runs. No browser interception of commands, tools, SSE or snapshots.
func TestPiNativeBrowser(t *testing.T) {
	runPiBrowser(t, "", "boundary-fixture")
}

func TestStoryboardBrowser(t *testing.T) {
	for _, mode := range []string{"automatic", "slash"} {
		t.Run(mode, func(t *testing.T) { runPiBrowser(t, mode, "boundary-fixture") })
		t.Run(mode+"-chat-only", func(t *testing.T) { runPiBrowser(t, mode, "boundary-chat-only") })
	}
}

func runPiBrowser(t *testing.T, storyboard, modelKey string) {
	env := boundaryEnvironment(t)
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() {
		if listener != nil {
			require.NoError(t, listener.Close())
		}
	})
	origin := "http://" + listener.Addr().String()
	auth, login, actor := canvasfixture.Access(t, env.db, origin)
	session := identityhttp.NewEmailAuthHandler(auth, origin, false)
	scope := domain.Scope{ActorID: actor.ID, ScopeID: actor.ScopeID, OrgID: actor.OrgID}
	owner := agentfixture.BusinessDatabase(t, env.adminURL)
	projects := workspacewire.ProvideWorkspaceLifecycleStore(owner)
	container, err := projects.EnsureIndependentCreation(t.Context(), actor)
	require.NoError(t, err)
	require.Equal(t, uuid.Nil, container.CanvasID)
	scope.ProjectID = container.ID
	_, model := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	var calls atomic.Int32
	var editedRevision atomic.Int64
	committed, interrupted := make(chan struct{}), make(chan struct{}, 1)
	acknowledgements := map[string]chan struct{}{
		"pan":     make(chan struct{}, 1),
		"first":   make(chan struct{}, 1),
		"preview": make(chan struct{}, 1),
	}
	if storyboard == "" {
		env.chatGates = []chatStreamGate{
			{prefix: "已完成远景", resume: acknowledgements["first"]},
			{prefix: "海面刚泛起一线光", aborted: interrupted},
		}
	}
	waitQueued := func(parent context.Context, count int) error {
		ctx, cancel := context.WithTimeout(parent, 20*time.Second)
		defer cancel()
		ticker := time.NewTicker(40 * time.Millisecond)
		defer ticker.Stop()
		for {
			var n, withdrawn int
			err := env.db.WithContext(ctx).Raw(`SELECT count(*) FILTER (WHERE e.event_type='run.input.queued'),
              count(*) FILTER (WHERE e.event_type='run.input.withdrawn')
              FROM agent.service_run_events e JOIN agent.service_runs r ON r.id=e.run_id
              JOIN agent.service_sessions ss ON ss.id=r.session_id WHERE ss.project_id=?`, scope.ProjectID).Row().Scan(&n, &withdrawn)
			if err != nil {
				return err
			}
			if withdrawn == 1 && n-withdrawn >= count {
				break
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-ticker.C:
			}
		}
		return nil
	}

	boundary := agentwire.NewBoundary(owner, func(ctx context.Context, s domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (reply domain.CallResult, err error) {
		defer func() {
			if err != nil && ctx.Err() == nil {
				t.Log("dispatch fixture:", err)
			}
		}()
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		if s.CanvasID == nil || *s.CanvasID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("expected fresh canvas")
		}
		step := calls.Add(1)
		messages, _ := json.Marshal(in.Messages)
		contains := func(text string) bool { return strings.Contains(string(messages), text) }
		if contains("撤回这句海风") {
			return domain.CallResult{}, fmt.Errorf("withdrawn input reached the model")
		}
		t.Logf("provider request %d (%d messages)", step, len(in.Messages))
		if storyboard != "" {
			if modelKey == "boundary-chat-only" && len(in.Tools) != 0 {
				t.Errorf("chat-only storyboard step %d offered %d unsupported tools", step, len(in.Tools))
			}
			// Release the first scene while the browser owns a real Space drag.
			if storyboard == "slash" && modelKey == "boundary-chat-only" && step == 1 {
				select {
				case <-acknowledgements["pan"]:
				case <-ctx.Done():
					return domain.CallResult{}, ctx.Err()
				case <-time.After(20 * time.Second):
					return domain.CallResult{}, fmt.Errorf("browser did not start panning")
				}
			}
			return storyboardReply(step, contains, modelKey == "boundary-chat-only")
		}
		switch step {
		case 1:
			if !contains("灯塔") {
				return domain.CallResult{}, fmt.Errorf("missing user goal")
			}
			// A deterministic barrier: the provider answers only after both browser
			// submissions have committed. Observe, never write the event store.
			if err := waitQueued(ctx, 2); err != nil {
				return domain.CallResult{}, err
			}
			return in.call(step, "canvas_inspect", gin.H{"canvas_id": s.CanvasID})
		case 2:
			if !contains("只写两镜夜景") || contains("补一句旁白") {
				return domain.CallResult{}, fmt.Errorf("steering order")
			}
			return in.call(step, "canvas_create_scene", gin.H{"canvas_id": s.CanvasID, "nodes": []gin.H{
				{"ref": "s1", "kind": "text", "title": "夜航 · 远景", "text": "灯塔划过夜色，海面泛起微光。"},
				{"ref": "s2", "kind": "text", "title": "夜航 · 近景", "text": "守塔人听到汽笛。"},
			}})
		case 3:
			if !contains("先说明完成了哪两镜") || contains("补一句旁白") {
				return domain.CallResult{}, fmt.Errorf("tool-time steering must precede follow-up")
			}
			return piReply("已完成远景和近景。"), nil
		case 4:
			if !contains("补一句旁白") {
				return domain.CallResult{}, fmt.Errorf("missing queued follow-up")
			}
			// Hold this reply until both the original tab and a cold subscriber
			// have read the prior answer, while the run is still uncommitted.
			select {
			case <-acknowledgements["preview"]:
				return piReply("旁白「最后一束光，留给归航的人。」"), nil
			case <-ctx.Done():
				return domain.CallResult{}, ctx.Err()
			case <-time.After(25 * time.Second):
				return domain.CallResult{}, fmt.Errorf("browser did not receive preview")
			}
		case 5:
			for _, part := range []string{"只写两镜夜景", "补一句旁白", "最后一束光", "已完成远景和近景", "先说明完成了哪两镜", "续写第二镜", `"role":"tool"`} {
				if !contains(part) {
					t.Errorf("missing restored message %s", part)
				}
			}
			return in.call(step, "canvas_inspect", gin.H{"canvas_id": s.CanvasID})
		case 6:
			// Derive the ID and revision exclusively from the inspection the model saw.
			var rawInspection string
			var inspection struct {
				Content struct {
					Revision int                          `json:"revision,string"`
					Nodes    []struct{ ID, Title string } `json:"nodes"`
				} `json:"structuredContent"`
			}
			if json.Unmarshal(in.Messages[len(in.Messages)-1].Content, &rawInspection) != nil || json.Unmarshal([]byte(rawInspection), &inspection) != nil {
				return domain.CallResult{}, fmt.Errorf("missing inspected scene")
			}
			node := ""
			for _, n := range inspection.Content.Nodes {
				if n.Title == "夜航 · 近景" {
					node = n.ID
				}
			}
			if node == "" || inspection.Content.Revision < 3 || !strings.Contains(rawInspection, "手动保留的潮声") {
				t.Errorf("missing manual edit in authorized re-read at revision %d", inspection.Content.Revision)
				return domain.CallResult{}, fmt.Errorf("missing inspected target")
			}
			for _, tool := range in.Tools {
				if tool.Name == "canvas_create_scene" {
					t.Error("in-place update must not offer a create tool")
				}
			}
			editedRevision.Store(int64(inspection.Content.Revision))
			return in.call(step, "canvas_patch_nodes", gin.H{"canvas_id": s.CanvasID, "expected_revision": inspection.Content.Revision, "updates": []gin.H{{"node_id": node, "text": "守塔人听到汽笛。\n\n他点亮了回家的灯。"}}})
		case 7:
			if !contains("停止验收") {
				return domain.CallResult{}, fmt.Errorf("unexpected extra request")
			}
			return piReply("海面刚泛起一线光。迟到的回复不应出现"), nil
		}
		return domain.CallResult{}, fmt.Errorf("unexpected dispatch %d", step)
	})
	var sockets *canvaslive.Handler
	canvasDB, lifecycle := serveCanvasMCP(t, env, boundary, scope, func(uuid.UUID) {
		if storyboard != "" || calls.Load() != 2 {
			return
		}
		select {
		case <-committed:
			return
		default:
			close(committed)
		}
		if err := waitQueued(t.Context(), 3); err != nil {
			t.Errorf("input while committing: %v", err)
		}
	}, &liveCanvasRoutes{
		authorize: canvaswire.WorkspaceProjectSocketAuthority(owner, session),
		bind: func(db *gorm.DB, runtime canvaswire.LiveRuntime, authority *canvaswire.AuthorityClient) func(uuid.UUID) {
			sockets = canvaswire.NewIndependentLive(origin, pgcanvas.NewIndependentStore(db, nil), runtime, authority)
			return sockets.Notify
		},
	})
	projects.WithCreationCanvasCheck(lifecycle.HasDocument)
	_, base, _ := serveAgentAPI(t, env, scope, boundary, func(group *gin.RouterGroup) {
		session.Register(group)
		sockets.Register(t.Context(), group)
		// Match public_api.go. The canvas reads the signed-in user's preferences
		// while it is still choosing a creation scope after a cold navigation.
		group.Use(session.RequireSession())
		identityhttp.NewSelfProfileHandler(identityapp.NewSelfProfile(pgidentity.NewSourceSelfProfileStore(owner), time.Now)).RegisterReadAndPreferences(group)
		group.Use(workspacehttp.RequireCreationScope(scopewire.ProvideRequestScopeAccess(owner)))
	}, func(group *gin.RouterGroup) {
		workspacehttp.RegisterIndependentCreation(group, projects.EnsureIndependentCreation)
		creation := gatewaywire.Creation{Runtime: &gatewaywire.Runtime{DB: owner}}
		creation.RegisterCreation(group)
		// The @ menu also looks up subject descriptions with text-only models.
		subjectStore := subjectwire.NewStore(owner, subjectwire.Objects{}, nil)
		subjecthttp.NewHandler(subjectapp.NewService(subjectStore, time.Now), subjectStore).Register(group)
		prompthttp.NewDraftHandler(promptwire.ProvideDraftStore(owner, subjectwire.NewPromptSources), func(c *gin.Context) (promptapp.Actor, error) {
			return promptwire.ActorFromPrincipal(identityhttp.Principal(c)), nil
		}).Register(group)
		group.GET("/test/barrier/:step", func(c *gin.Context) {
			step := c.Param("step")
			if ack := acknowledgements[step]; ack != nil {
				select {
				case ack <- struct{}{}:
					c.Status(http.StatusNoContent)
				default:
					c.AbortWithStatus(http.StatusConflict)
				}
				return
			}
			var ch <-chan struct{}
			switch step {
			case "commit":
				ch = committed
			case "stop":
				ch = interrupted
			default:
				c.AbortWithStatus(404)
				return
			}
			select {
			case <-c.Request.Context().Done():
			case <-ch:
				c.Status(204)
			case <-time.After(15 * time.Second):
				c.AbortWithStatus(504)
			}
		})
	})
	require.NoError(t, listener.Close())
	listener = nil // The browser fixture can now bind the reserved origin.
	command := exec.CommandContext(t.Context(), "node", "tests/browser/pi-native.mjs", strings.Split(base, "/api/")[0], scope.ProjectID.String(), scope.ActorID.String(), scope.ScopeID.String(), model.ID.String())
	command.Dir = "../../../frontend"
	command.Args = append(command.Args, storyboard, modelKey)
	command.Env = append(os.Environ(), "NO_PROXY=127.0.0.1,localhost", "PI_BROWSER_URL="+origin, "PI_QA_ACCESS="+login.AccessToken, "PI_QA_CSRF="+login.CSRFToken, "PI_QA_SESSION="+actor.SessionID.String())
	output, err := command.CombinedOutput()
	t.Log(string(output))
	require.NoError(t, err)
	var id uuid.UUID
	require.NoError(t, env.db.Raw("SELECT canvas_id FROM agent.service_sessions WHERE project_id=?", scope.ProjectID).Row().Scan(&id))
	bound, err := projects.EnsureIndependentCreation(t.Context(), actor)
	require.NoError(t, err)
	require.NotEqual(t, uuid.Nil, bound.CanvasID)
	require.NotEqual(t, bound.CanvasID, id)
	require.NoError(t, boundary.CheckCanvas(t.Context(), actor, container.ID, id))
	if storyboard != "" {
		expectedCalls := int32(2)
		if storyboard == "slash" {
			expectedCalls++ // Follow up on exactly one referenced shot.
		}
		require.Equal(t, expectedCalls, calls.Load())
		var nodes []struct {
			ID     uuid.UUID
			Config json.RawMessage
		}
		require.NoError(t, canvasDB.Table("canvas.node").Select("id, config").Where("document_id = ? AND NOT is_delete", id).Find(&nodes).Error)
		require.Len(t, nodes, 2)
		updated := 0
		for _, n := range nodes {
			require.Contains(t, string(n.Config), "storyboard")
			if strings.Contains(string(n.Config), "我在这里等你。") {
				updated++
			}
		}
		require.Equal(t, 1, updated)
		return
	}
	var revision, count int
	require.NoError(t, canvasDB.Raw("SELECT revision FROM canvas.document WHERE id=?", id).Row().Scan(&revision))
	require.Equal(t, int(editedRevision.Load())+1, revision)
	require.NoError(t, canvasDB.Raw("SELECT count(*) FROM canvas.node WHERE document_id=? AND NOT is_delete", id).Row().Scan(&count))
	require.Equal(t, 2, count)
	var document string
	require.NoError(t, canvasDB.Raw("SELECT row_to_json(n)::text FROM canvas.node n WHERE document_id=? AND title='夜航 · 近景'", id).Row().Scan(&document))
	require.Contains(t, document, "他点亮了回家的灯")
	require.NoError(t, canvasDB.Raw("SELECT row_to_json(n)::text FROM canvas.node n WHERE document_id=? AND title='夜航 · 远景'", id).Row().Scan(&document))
	require.Contains(t, document, "手动保留的潮声")
	var runs []string
	require.NoError(t, env.db.Raw("SELECT r.id FROM agent.service_runs r JOIN agent.service_sessions s ON r.session_id=s.id WHERE s.project_id=? AND r.status='completed'", scope.ProjectID).Scan(&runs).Error)
	require.Len(t, runs, 2)
	require.NoError(t, canvasDB.Raw("SELECT count(*) FROM canvas.mcp_call_receipt WHERE run_id IN ? AND receipt->>'name' IN ('create_scene','patch_nodes')", runs).Row().Scan(&count))
	require.Equal(t, 2, count)
	require.NoError(t, env.db.Raw("SELECT count(*) FROM agent.service_runs r JOIN agent.service_sessions s ON r.session_id=s.id WHERE s.project_id=? AND r.status='cancelled'", scope.ProjectID).Row().Scan(&count))
	require.Equal(t, 1, count)
	require.Equal(t, int32(7), calls.Load())
	for kind, want := range map[string]int{"run.input.queued": 5, "run.input.withdrawn": 1, "run.input.claimed": 3, "run.input.included": 3} {
		require.NoError(t, env.db.Raw("SELECT count(*) FROM agent.service_run_events e JOIN agent.service_runs r ON r.id=e.run_id JOIN agent.service_sessions s ON s.id=r.session_id WHERE s.project_id=? AND e.event_type=?", scope.ProjectID, kind).Row().Scan(&count))
		require.Equal(t, want, count, kind)
	}
}

// Reject a menu-only selection. The provider must receive both the pinned
// method's actual instructions and the structured output contract.
func storyboardReply(step int32, contains func(string) bool, leadIn bool) (domain.CallResult, error) {
	switch step {
	case 1:
		for _, part := range []string{"灯塔夜航", "短剧分镜与首尾帧提示词", "duration_seconds"} {
			if !contains(part) {
				return domain.CallResult{}, fmt.Errorf("missing storyboard context %s", part)
			}
		}
		// Reproduce an observed provider response: a separate sentence before the complete object.
		prefix := ""
		if leadIn {
			prefix = "先看灯塔，再看守塔人，按顺序分两镜。\n\n"
		}
		return piReply(prefix + `{"reply":"用一远一近交代归航与等待。","cards":[{"kind":"shot","title":"雾中灯塔","framing":"远景","movement":"缓慢横移","duration_seconds":3,"description":"灯塔照亮了退潮的礁石。","dialogue":"无","image_prompt":"海雾里的一束光"},{"kind":"shot","title":"守塔人","framing":"近景","movement":"推近","duration_seconds":2,"description":"守塔人把灯移到窗前。","dialogue":"你回来了。"}]}`), nil
	case 2:
		if !contains("你回来了。") || !contains("每个目标只改指定字段") {
			return domain.CallResult{}, fmt.Errorf("missing selected shot or scoped field skill")
		}
		return piReply("我在这里等你。"), nil
	case 3:
		for _, part := range []string{"我在这里等你。", "两个结尾让我选", "studio-ui"} {
			if !contains(part) {
				return domain.CallResult{}, fmt.Errorf("missing updated reference or interactive contract %s", part)
			}
		}
		return piReply("灯还亮着。\n\n```studio-ui\n" +
			`{"component":"Choice","label":"结尾","options":["留一盏灯","熄灯出门"]}` +
			"\n```"), nil
	}
	return domain.CallResult{}, fmt.Errorf("unexpected storyboard request %d", step)
}
