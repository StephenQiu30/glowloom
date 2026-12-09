package canvas_test

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"

	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	workspaceevent "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/event"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	kafkainbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/kafka"
	pginbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/postgres"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
	kafkaoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/kafka"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestIndependentCanvasDatabaseWritesAndDeliversYjs(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN") == "" || os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL") == "" {
		t.Skip("set isolated Canvas authority and Redis fixtures")
	}
	db, lifecycle := independentCanvasLifecycle(t)
	backendDB := canvasDB(t, "GLOWLOOM_TEST_CANVAS_AUTHORITY_DB_DSN")
	ctx := t.Context()
	router := gin.New()
	server := httptest.NewUnstartedServer(router)
	t.Cleanup(server.Close)
	origin := "http://" + server.Listener.Addr().String()
	loginService, login, actor := canvasAccessFixture(t, backendDB, origin)
	projects := workspacewire.ProvideWorkspaceLifecycleStore(backendDB).WithCanvasProvisioning()
	projectKey := uuid.New()
	project, err := workspaceapp.NewCreateProjectCommand(projects, time.Now).
		ExecuteIdempotent(ctx, actor, projectKey, workspacesource.CreateProjectInput{Name: "独立数据库联调", AspectRatio: "16:9", StyleType: "realistic", RequestID: uuid.NewString()})
	require.NoError(t, err)
	require.Equal(t, "provisioning", project.Status)
	recovery := workspaceapp.NewProjectCreationRecoveryQuery(projects)
	pending, err := recovery.Resolve(ctx, actor, projectKey)
	require.NoError(t, err)
	require.Equal(t, "pending", pending.State)
	var operation uuid.UUID
	require.NoError(t, backendDB.Raw(`SELECT canvas_operation_id FROM workspace.project_creation_receipt WHERE project_id=?`, project.ID).Row().Scan(&operation))
	worker := workspaceapp.NewProjectProvisioningWorker(projects, lifecycle)
	events := canvaswire.NewLifecycleEvents(workspaceevent.NewProjectProvisioningHandler(worker), lifecycle, pginbox.NewStore(backendDB))
	var provision struct {
		PartitionKey string
		Payload      []byte
	}
	require.NoError(t, backendDB.Raw(`SELECT partition_key,payload FROM infra.outbox WHERE id=? AND topic=?`, operation,
		workspaceapp.ProjectCanvasProvisionTopic).Scan(&provision).Error)
	deliverCanvasEvent(t, events, operation, inbox.Record{Topic: workspaceapp.ProjectCanvasProvisionTopic, Key: []byte(provision.PartitionKey), Value: provision.Payload})
	created, err := recovery.Resolve(ctx, actor, projectKey)
	require.NoError(t, err)
	require.Equal(t, "created", created.State)
	require.Equal(t, &project.CanvasID, created.CanvasID)
	var legacyDocuments int
	require.NoError(t, backendDB.Raw(`SELECT count(*) FROM canvas.document WHERE id=?`, project.CanvasID).Scan(&legacyDocuments).Error)
	require.Zero(t, legacyDocuments)
	business := agentwire.NewBoundary(backendDB, nil)
	run := agentdomain.Admission{
		RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: agentdomain.Hash([]byte("create independent canvas cards")),
		Scope: agentdomain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project.ID, CanvasID: &project.CanvasID},
	}
	require.NoError(t, business.Store.AdmitRun(ctx, run))
	businessToken := uuid.NewString()
	businessRouter := gin.New()
	business.BusinessHandler(businessToken).WithCanvasGrantIssuer(business.IssueCanvasGrant).Register(businessRouter)
	businessHTTP := httptest.NewServer(businessRouter)
	t.Cleanup(businessHTTP.Close)
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	grpcServer := grpc.NewServer()
	token := uuid.NewString()
	auth := identityhttp.NewEmailAuthHandler(loginService, origin, false)
	pb.RegisterCanvasAuthorityServer(grpcServer, canvaswire.NewAuthorityServer(business.Store, nil, token, origin).
		WithProjectSocketAuthority(canvaswire.WorkspaceProjectSocketAuthority(backendDB, auth)).
		WithGrantProjectAuthority(canvaswire.WorkspaceGrantProjectAuthority(backendDB)))
	go func() { _ = grpcServer.Serve(listener) }()
	t.Cleanup(grpcServer.Stop)
	authority, err := canvaswire.NewAuthorityClient("grpc://"+listener.Addr().String(), token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = authority.Close() })
	runtime := canvasfixture.RuntimeClient(t)
	store := pgcanvas.NewIndependentStore(db, nil)
	live := canvaswire.NewIndependentLive(origin, store, runtime, authority)
	api := router.Group("/api")
	live.Register(ctx, api)
	canvaswire.RegisterIndependentLocation(api, origin, store, authority)
	router.Any("/internal/canvas-mcp", gin.WrapH(agentwire.NewIndependentCanvasMCP(db, authority, runtime, live.Notify)))
	runPi := func(callCtx context.Context, title string) ([]byte, error) {
		command := exec.CommandContext(callCtx, "pnpm", "test", "--runTestsByPath", "tests/pi-runtime.test.ts", "-t", "calls the isolated Canvas MCP")
		command.Dir = "../../../agent"
		command.Env = append(os.Environ(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN="+origin,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS="+businessHTTP.URL,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN="+run.RootRunID.String(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN="+businessToken,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TITLE="+title,
		)
		return command.CombinedOutput()
	}
	browser := os.Getenv("GLOWLOOM_TEST_CANVAS_BROWSER_EXE")
	if browser != "" {
		vite, err := url.Parse(os.Getenv("GLOWLOOM_TEST_CANVAS_BROWSER_VITE"))
		require.NoError(t, err)
		require.Equal(t, "http", vite.Scheme)
		require.Equal(t, "127.0.0.1", vite.Hostname())
		proxy := httputil.NewSingleHostReverseProxy(vite)
		router.NoRoute(gin.WrapH(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Host = vite.Host
			proxy.ServeHTTP(w, r)
		})))
		router.GET("/__canvas-browser/start", func(c *gin.Context) {
			http.SetCookie(c.Writer, &http.Cookie{Name: "glowloom_access", Value: login.AccessToken, Path: "/", HttpOnly: true})
			http.SetCookie(c.Writer, &http.Cookie{Name: "glowloom_csrf", Value: login.CSRFToken, Path: "/"})
			query := url.Values{"canvas": {project.CanvasID.String()}, "project": {project.ID.String()}, "actor": {actor.ID.String()}, "space": {actor.ScopeID.String()}}
			c.Redirect(http.StatusSeeOther, "/tests/browser/canvas.html?"+query.Encode())
		})
		router.POST("/__canvas-browser/commit", func(c *gin.Context) {
			_, err := authority.AuthorizeProjectSocket(c.Request.Context(), c.Request, project.CanvasID, project.ID, actor.ScopeID, login.CSRFToken)
			if err != nil {
				c.String(http.StatusForbidden, "%v", err)
				return
			}
			commandCtx, cancel := context.WithTimeout(c.Request.Context(), 25*time.Second)
			defer cancel()
			output, err := runPi(commandCtx, "浏览器实时验收节点")
			if err != nil {
				c.String(http.StatusInternalServerError, "%s: %v", output, err)
				return
			}
			c.Status(http.StatusNoContent)
		})
	}
	server.Start()
	cookies := &http.Request{Header: make(http.Header)}
	cookies.Header.Set("Origin", origin)
	cookies.AddCookie(&http.Cookie{Name: "glowloom_access", Value: login.AccessToken})
	cookies.AddCookie(&http.Cookie{Name: "glowloom_csrf", Value: login.CSRFToken})
	socketURL := "ws" + strings.TrimPrefix(origin, "http") + "/api/canvases/" + project.CanvasID.String() + "/live?yjs_delta=1"
	socket, _, err := websocket.Dial(ctx, socketURL, &websocket.DialOptions{HTTPHeader: cookies.Header})
	require.NoError(t, err)
	t.Cleanup(func() { _ = socket.CloseNow() })
	liveSend(t, socket, map[string]any{"type": "join", "protocol_version": canvasapp.ProtocolVersion, "client_id": uuid.New(), "scope_id": actor.ScopeID, "csrf_token": login.CSRFToken})
	joined := readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "yjs_snapshot" || packet.Type == "error" })
	require.Equal(t, "yjs_snapshot", joined.Type, "%+v", joined)

	admission, err := authority.AuthorizeProjectSocket(ctx, cookies, project.CanvasID, project.ID, actor.ScopeID, login.CSRFToken)
	require.NoError(t, err)
	accepted, card, err := commitIndependentTestCard(ctx, store, runtime, admission, "独立库实时节点")
	require.NoError(t, err)
	require.Equal(t, canvasapp.YjsReceiptStatusAccepted, accepted.Status)
	live.Notify(project.CanvasID)
	deltaCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	delta, _, _, err := readPerformancePacket(deltaCtx, socket, "yjs_delta")
	require.NoError(t, err)
	require.NotNil(t, delta.Delta)
	require.Contains(t, string(delta.Delta.Updates[0].Document), card.Title)
	var localNodes, oldNodes int
	require.NoError(t, db.Raw(`SELECT count(*) FROM canvas.node WHERE document_id=? AND id=?`, project.CanvasID, card.ID).Scan(&localNodes).Error)
	require.NoError(t, backendDB.Raw(`SELECT count(*) FROM canvas.node WHERE document_id=? AND id=?`, project.CanvasID, card.ID).Scan(&oldNodes).Error)
	require.Equal(t, 1, localNodes)
	require.Zero(t, oldNodes)
	if browser == "" && os.Getenv("GLOWLOOM_TEST_CANVAS_AGENT_LOOP") == "1" {
		output, err := runPi(ctx, "浏览器实时验收节点")
		require.NoError(t, err, "%s", output)
		delta, _, _, err := readPerformancePacket(ctx, socket, "yjs_delta")
		require.NoError(t, err)
		require.Contains(t, string(delta.Delta.Updates[0].Document), "浏览器实时验收节点")
	}

	if browser != "" {
		require.NoError(t, socket.CloseNow())
		browserCtx, cancel := context.WithTimeout(ctx, 75*time.Second)
		defer cancel()
		command := exec.CommandContext(browserCtx, "node", "tests/browser/check-independent-canvas.mjs", browser, origin+"/__canvas-browser/start")
		command.Dir = "../../../frontend"
		output, err := command.CombinedOutput()
		require.NoError(t, err, "%s", output)
		t.Log(strings.TrimSpace(string(output)))
		socket, _, err = websocket.Dial(ctx, socketURL, &websocket.DialOptions{HTTPHeader: cookies.Header})
		require.NoError(t, err)
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": canvasapp.ProtocolVersion, "client_id": uuid.New(), "scope_id": actor.ScopeID, "csrf_token": login.CSRFToken})
		readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "yjs_snapshot" })
	}
	if browser != "" || os.Getenv("GLOWLOOM_TEST_CANVAS_AGENT_LOOP") == "1" {
		var count int
		require.NoError(t, db.Raw(`SELECT count(*) FROM canvas.mcp_call_receipt WHERE run_id=? AND document_id=?`, run.RootRunID, project.CanvasID).Scan(&count).Error)
		require.Equal(t, 1, count)
		require.NoError(t, backendDB.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=?`, run.RootRunID).Scan(&count).Error)
		require.Zero(t, count)
	}
	require.NoError(t, backendDB.Exec(`UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?`, login.Session.ID).Error)
	var revocation struct {
		ID      uuid.UUID
		Payload []byte
	}
	require.NoError(t, backendDB.Raw(`SELECT id,payload FROM infra.outbox WHERE topic=? AND partition_key=?`,
		canvaswire.AuthorityInvalidationTopic, login.Session.ID.String()).Scan(&revocation).Error)
	require.NotEqual(t, uuid.Nil, revocation.ID)
	wire := inbox.Record{Topic: canvaswire.AuthorityInvalidationTopic, Key: []byte(login.Session.ID.String()), Value: revocation.Payload}
	deliverCanvasEvent(t, events, revocation.ID, wire)
	require.NoError(t, events.Handle(ctx, wire))
	var receiptCount int
	require.NoError(t, backendDB.Raw(`SELECT count(*) FROM infra.processed_event WHERE consumer=? AND event_id=?`,
		canvaswire.AuthorityReceiptConsumer, revocation.ID).Scan(&receiptCount).Error)
	require.Equal(t, 1, receiptCount)
	_, err = store.ReadYjsHead(canvasapp.WithAccessAdmission(ctx, admission), admission.Actor, project.CanvasID)
	require.ErrorIs(t, err, identity.ErrForbidden)
	liveSend(t, socket, map[string]any{"type": "sync"})
	rejected := readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "error" })
	require.Equal(t, http.StatusUnauthorized, rejected.Status)
}

type canvasEventHandler func(context.Context, inbox.Record) error

func (h canvasEventHandler) Handle(ctx context.Context, record inbox.Record) error {
	return h(ctx, record)
}

func deliverCanvasEvent(t *testing.T, sink inbox.Handler, id uuid.UUID, record inbox.Record) {
	t.Helper()
	brokers := os.Getenv("GLOWLOOM_TEST_CANVAS_KAFKA_BROKERS")
	if brokers == "" {
		require.NoError(t, sink.Handle(t.Context(), record))
		return
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	producer, err := kafkaconn.Open(brokers)
	require.NoError(t, err)
	defer producer.Close()
	deliveryUnavailable := errors.New("injected temporary Canvas unavailability")
	attempts := 0
	handler := canvasEventHandler(func(ctx context.Context, message inbox.Record) error {
		if string(message.Value) != string(record.Value) {
			return nil
		}
		attempts++
		if attempts == 1 {
			return deliveryUnavailable
		}
		return sink.Handle(ctx, message)
	})
	consumer, err := kafkainbox.NewConsumer(brokers, "canvas-integration-"+id.String(), []string{record.Topic}, handler)
	require.NoError(t, err)
	defer consumer.Close()
	require.NoError(t, kafkaoutbox.NewPublisher(producer.Client).Publish(ctx, outbox.Event{
		ID: id.String(), Topic: record.Topic, PartitionKey: string(record.Key), Payload: record.Value,
	}))
	for attempts != 2 {
		handled, err := consumer.RunOnce(ctx)
		if errors.Is(err, deliveryUnavailable) {
			require.False(t, handled)
			continue
		}
		require.NoError(t, err)
	}
	t.Logf("Kafka re-delivered %s at the original offset after an uncommitted failure", record.Topic)
}

func commitIndependentTestCard(ctx context.Context, store *pgcanvas.Store, runtime canvasapp.YjsCommandRuntime, admission canvasapp.AccessAdmission, title string) (canvasapp.YjsReceipt, canvasdomain.Node, error) {
	authorized := canvasapp.WithAccessAdmission(ctx, admission)
	commands := canvasapp.NewYjsService(store, runtime)
	card := resourceNode("text")
	card.Title = title
	card.Config.Text = ptr("数据只写入 Canvas 数据库")
	state, err := commands.Load(authorized, admission.Actor, admission.DocumentID)
	if err != nil {
		return canvasapp.YjsReceipt{}, card, err
	}
	if !state.Document.Permissions.Write {
		return canvasapp.YjsReceipt{}, card, fmt.Errorf("Canvas was read-only at the start of the command")
	}
	input := canvasapp.YjsCommandInput{
		CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: int64(state.Document.Revision),
		ExpectedCommitSeq: &state.CommitSeq,
		Operations:        []canvasdomain.Operation{{Type: "create_node", Node: &card}},
	}
	prepared, err := commands.PrepareCommands(authorized, admission.Actor, admission.DocumentID, input)
	if err != nil {
		return canvasapp.YjsReceipt{}, card, err
	}
	receipt, err := commands.CommitCommands(authorized, admission.Actor, prepared)
	return receipt, card, err
}
