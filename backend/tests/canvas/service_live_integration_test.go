package canvas_test

import (
	"context"
	"encoding/json"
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
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"

	"gorm.io/gorm"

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
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/media/contract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
	kafkaoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/kafka"
	pgoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/postgres"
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
	projects := workspacewire.ProvideWorkspaceLifecycleStore(backendDB).WithCreationCanvasCheck(lifecycle.HasDocument)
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
	require.NoError(t, business.WithCanvasBindings(lifecycle).CheckCanvas(ctx, actor, project.ID, project.CanvasID))
	require.ErrorIs(t, business.CheckCanvas(ctx, actor, project.ID, uuid.New()), agentdomain.ErrNotFound)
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
		WithGrantProjectAuthority(canvaswire.WorkspaceGrantProjectAuthority(backendDB)).
		WithMediaFacts(backendDB))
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
	runPi := canvasPiRunner(origin, businessHTTP.URL, run.RootRunID, businessToken)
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
	socketURL := "ws" + strings.TrimPrefix(origin, "http") + "/api/internal/canvases/" + project.CanvasID.String() + "/commands"
	socket := dialCanvasService(ctx, t, socketURL, cookies.Header)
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
	publishCanvasActivity(t, db, events, project.ID)
	var activity string
	require.NoError(t, backendDB.Raw(`SELECT basis FROM workspace.project_activity WHERE project_id=?`, project.ID).Row().Scan(&activity))
	require.Equal(t, "content", activity)
	if browser == "" && os.Getenv("GLOWLOOM_TEST_CANVAS_AGENT_LOOP") == "1" {
		verifyPiEdits(t, socket, delta.Delta.Updates[0].CommitSeq, "浏览器实时验收节点", runPi)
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
		socket = dialCanvasService(ctx, t, socketURL, cookies.Header)
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": canvasapp.ProtocolVersion, "client_id": uuid.New(), "scope_id": actor.ScopeID, "csrf_token": login.CSRFToken})
		readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "yjs_snapshot" })
	}
	if browser != "" || os.Getenv("GLOWLOOM_TEST_CANVAS_AGENT_LOOP") == "1" {
		// The Pi fixture creates a text card, then continues on the same
		// card. Each tool call must leave exactly one independent receipt.
		var receipts []string
		require.NoError(t, db.Raw(`SELECT (receipt->>'name') || '/' || (receipt->>'status')
			FROM canvas.mcp_call_receipt WHERE run_id=? AND document_id=?
			ORDER BY (receipt->'result'->>'commit_seq')::bigint`, run.RootRunID, project.CanvasID).Scan(&receipts).Error)
		require.Equal(t, []string{"create_scene/completed", "patch_nodes/completed"}, receipts)
		var count int
		require.NoError(t, backendDB.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=?`, run.RootRunID).Scan(&count).Error)
		require.Zero(t, count)
	}
	verifyIndependentMCPUpdateAndDelete(t, origin, business, run.RootRunID, lifecycle, project.CanvasID, card.ID, socket)
	verifyIndependentMediaReference(t, backendDB, db, store, authority, lifecycle, runtime, business, run.RootRunID, admission)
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

func dialCanvasService(ctx context.Context, t *testing.T, address string, headers http.Header) *websocket.Conn {
	t.Helper()
	headers = headers.Clone()
	headers.Set("X-Canvas-Runtime", canvasfixture.RuntimeToken)
	socket, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: headers}) //nolint:bodyclose // Dial owns the handshake body.
	require.NoError(t, err)
	t.Cleanup(func() { _ = socket.CloseNow() })
	return socket
}

func canvasPiRunner(origin, business string, run uuid.UUID, token string) func(context.Context, string) ([]byte, error) {
	return func(ctx context.Context, title string) ([]byte, error) {
		command := exec.CommandContext(ctx, "pnpm", "test", "--runTestsByPath", "tests/pi-runtime.test.ts", "-t", "calls the isolated Canvas MCP")
		command.Dir = "../../../agent"
		command.Env = append(os.Environ(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN="+origin,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS="+business,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN="+run.String(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN="+token,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TITLE="+title,
		)
		return command.CombinedOutput()
	}
}

// Pi creates a card, then edits it. Keep reading control frames during startup
// and consume both commits, even when the transport batches them in one delta.
func verifyPiEdits(t *testing.T, socket *websocket.Conn, previous canvasapp.Revision, title string, run func(context.Context, string) ([]byte, error)) {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	expected := []string{title, "在原卡续写第二镜"}
	var packets []performancePacket
	var readErr error
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		for n := 0; n < len(expected); {
			packet, _, _, err := readPerformancePacket(ctx, socket, "yjs_delta")
			if err != nil || packet.Delta == nil || len(packet.Delta.Updates) == 0 {
				readErr = err
				return
			}
			packets = append(packets, packet)
			n += len(packet.Delta.Updates)
		}
	}()
	output, err := run(ctx, title)
	if err != nil {
		stop()
	}
	<-readDone
	require.NoError(t, err, "%s", output)
	t.Logf("Pi runtime: %s", output)
	require.NoError(t, readErr)
	seen := 0
	for _, packet := range packets {
		for _, change := range packet.Delta.Updates {
			require.Less(t, seen, len(expected))
			require.Equal(t, previous+canvasapp.Revision(seen+1), change.CommitSeq)
			require.Contains(t, string(change.Document), expected[seen])
			seen++
		}
	}
	require.Equal(t, len(expected), seen, "both Pi edits must reach the live editor")
}

func verifyIndependentMCPUpdateAndDelete(t *testing.T, origin string, business *agentwire.Boundary, run uuid.UUID, lifecycle *canvaswire.LifecycleClient, document, node uuid.UUID, socket *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	grant, err := business.IssueCanvasGrant(ctx, run)
	require.NoError(t, err)
	client, err := mcp.NewClient(&mcp.Implementation{Name: "canvas-mutation-integration"}, nil).Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint: origin + "/internal/canvas-mcp", HTTPClient: &http.Client{Transport: canvasGrantTransport(grant.GrantID.String())}, DisableStandaloneSSE: true,
	}, nil)
	require.NoError(t, err)
	defer func() { assert.NoError(t, client.Close()) }()
	head, err := lifecycle.ReadDocumentMetadata(ctx, document)
	require.NoError(t, err)
	patched, err := client.CallTool(ctx, &mcp.CallToolParams{Name: "patch_nodes", Arguments: map[string]any{
		"operation_id": uuid.NewString(), "expected_revision": head.Revision,
		"updates": []map[string]any{{"node_id": node.String(), "title": "MCP 更新后的节点"}},
	}})
	require.NoError(t, err)
	require.False(t, patched.IsError, "%+v", patched.StructuredContent)
	delta, _, _, err := readPerformancePacket(ctx, socket, "yjs_delta")
	require.NoError(t, err)
	require.Contains(t, string(delta.Delta.Updates[0].Document), "MCP 更新后的节点")

	deleteID := uuid.NewString()
	deleteParams := &mcp.CallToolParams{Name: "delete_elements", Arguments: map[string]any{
		"operation_id": deleteID, "expected_revision": head.Revision + 1, "node_ids": []string{node.String()},
	}}
	deleted, err := client.CallTool(ctx, deleteParams)
	require.NoError(t, err)
	require.False(t, deleted.IsError, "%+v", deleted.StructuredContent)
	delta, _, _, err = readPerformancePacket(ctx, socket, "yjs_delta")
	require.NoError(t, err)
	require.NotContains(t, string(delta.Delta.Updates[0].Document), node.String())
	replayed, err := client.CallTool(ctx, deleteParams)
	require.NoError(t, err)
	require.Equal(t, deleted.StructuredContent, replayed.StructuredContent)
	body, err := json.Marshal(deleteParams.Arguments)
	require.NoError(t, err)
	recovered, err := client.ReadResource(ctx, &mcp.ReadResourceParams{URI: "glowloom://canvas/receipts/" + deleteID + "/" + agentdomain.Hash(body)})
	require.NoError(t, err)
	require.Len(t, recovered.Contents, 1)
	var receipt agentdomain.CallReceipt
	require.NoError(t, json.Unmarshal([]byte(recovered.Contents[0].Text), &receipt))
	require.Equal(t, run, receipt.RootRunID)
	require.Equal(t, deleteID, receipt.Call.CallID)
	require.Equal(t, "delete_elements", receipt.Name)
	require.NotEqual(t, uuid.Nil, receipt.ReceiptID)
}

func verifyIndependentMediaReference(t *testing.T, backendDB, canvasDB *gorm.DB, store *pgcanvas.Store, authority *canvaswire.AuthorityClient, lifecycle *canvaswire.LifecycleClient, runtime canvasapp.YjsCommandRuntime, business *agentwire.Boundary, run uuid.UUID, admission canvasapp.AccessAdmission) {
	t.Helper()
	ctx := t.Context()
	seedAsset := func() uuid.UUID {
		asset := uuid.New()
		key := "projects/" + admission.ProjectID.String() + "/image/2026/12/" + asset.String() + ".png"
		location := seedCanvasMetadataLocation(t, backendDB, key)
		require.NoError(t, backendDB.Exec(`INSERT INTO media.media_asset
(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,width,height,moderation_status)
VALUES(?,?,'image','upload','ready',?,?,'fixture.png','image/png',16,1,1,'passed')`,
			asset, admission.ProjectID, key, location).Error)
		return asset
	}
	asset := seedAsset()
	grant, err := business.IssueCanvasGrant(ctx, run)
	require.NoError(t, err)
	_, agentAccess, err := authority.AuthorizeGrantProject(ctx, grant.GrantID, admission.DocumentID, admission.ProjectID)
	require.NoError(t, err)
	missing := uuid.New()
	for _, proof := range []canvasapp.AccessAdmission{admission, agentAccess} {
		facts, err := proof.MediaFacts(ctx, []uuid.UUID{asset, missing})
		require.NoError(t, err)
		require.Len(t, facts, 1)
		require.Equal(t, "image", facts[asset].Kind)
		require.EqualValues(t, 1, facts[asset].Revision)
	}
	request := canvasapp.WithAccessAdmission(ctx, admission)
	service := canvasapp.NewYjsService(store, runtime)
	prepare := func(asset uuid.UUID) (canvasapp.PreparedYjsCommands, uuid.UUID) {
		base, err := service.Load(request, admission.Actor, admission.DocumentID)
		require.NoError(t, err)
		node := resourceNode("image")
		node.RefID = &asset
		prepared, err := service.PrepareCommands(request, admission.Actor, admission.DocumentID, canvasapp.YjsCommandInput{
			CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: int64(base.Document.Revision), ExpectedCommitSeq: &base.CommitSeq,
			Operations: []canvasdomain.Operation{{Type: "create_node", Node: &node}},
		})
		require.NoError(t, err)
		return prepared, node.ID
	}
	prepared, node := prepare(asset)
	outcome, err := service.CommitCommands(request, admission.Actor, prepared)
	require.NoError(t, err)
	require.Equal(t, canvasapp.YjsReceiptStatusAccepted, outcome.Status, outcome.Code)
	var stored uuid.UUID
	require.NoError(t, canvasDB.Raw(`SELECT ref_id FROM canvas.node WHERE id=? AND document_id=?`, node, admission.DocumentID).Row().Scan(&stored))
	require.Equal(t, asset, stored)
	fenced := seedAsset()
	stale, late := prepare(fenced)
	fence, err := lifecycle.PrepareAssetPurge(ctx, mediawire.AssetPurge{AssetID: fenced, PurgeID: uuid.New(), Revision: 1})
	require.NoError(t, err)
	require.Equal(t, mediawire.AssetPurgePrepared, fence)
	rejected, err := service.CommitCommands(request, admission.Actor, stale)
	require.NoError(t, err)
	require.Equal(t, canvasapp.YjsReceiptStatusRejected, rejected.Status)
	require.Equal(t, "source_unavailable", rejected.Code)
	var lateCount int
	require.NoError(t, canvasDB.Raw(`SELECT count(*) FROM canvas.node WHERE id=?`, late).Row().Scan(&lateCount))
	require.Zero(t, lateCount)
}

type canvasEventHandler func(context.Context, inbox.Record) error

func (h canvasEventHandler) Handle(ctx context.Context, record inbox.Record) error {
	return h(ctx, record)
}

func publishCanvasActivity(t *testing.T, canvasDB *gorm.DB, sink inbox.Handler, project uuid.UUID) {
	t.Helper()
	const topic = canvaswire.DocumentChangedTopic
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	var event struct {
		ID      uuid.UUID
		Payload []byte
	}
	require.NoError(t, canvasDB.Raw(`SELECT id,payload FROM infra.outbox
WHERE topic=? AND partition_key=? AND payload->'data'->>'project_content_changed'='true'`, topic, project.String()).
		Row().Scan(&event.ID, &event.Payload))
	brokers := os.Getenv("GLOWLOOM_TEST_CANVAS_KAFKA_BROKERS")
	if brokers == "" {
		require.NoError(t, sink.Handle(ctx, inbox.Record{Topic: topic, Key: []byte(project.String()), Value: event.Payload}))
		return
	}
	producer, err := kafkaconn.Open(brokers)
	require.NoError(t, err)
	defer producer.Close()
	relay := outbox.NewRelay(pgoutbox.NewStore(canvasDB), kafkaoutbox.NewPublisher(producer.Client))
	for {
		var published bool
		require.NoError(t, canvasDB.Raw(`SELECT published_at IS NOT NULL FROM infra.outbox WHERE id=?`, event.ID).Row().Scan(&published))
		if published {
			break
		}
		sent, err := relay.RunOnce(ctx)
		require.NoError(t, err)
		require.True(t, sent, "Canvas must publish its own committed outbox")
	}
	applied := false
	handler := canvasEventHandler(func(ctx context.Context, record inbox.Record) error {
		if string(record.Key) != project.String() || string(record.Value) != string(event.Payload) {
			return nil
		}
		applied = true
		return sink.Handle(ctx, record)
	})
	consumer, err := kafkainbox.NewConsumer(brokers, "canvas-activity-test-"+event.ID.String(), []string{topic}, handler)
	require.NoError(t, err)
	defer consumer.Close()
	for !applied {
		_, err := consumer.RunOnce(ctx)
		require.NoError(t, err)
	}
	t.Log("Canvas published its committed activity over Kafka and Backend applied it")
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

// The home conversation starts with a media container, not a provisioned
// project. Exercise the real cross-database registration and document command.
func TestIndependentCanvasTeamConversationCreatesSharedDocument(t *testing.T) {
	ctx := t.Context()
	db := independentCanvasDatabase(t)
	owner, member, team, _ := newTeamLiveFixtures(t)
	projects := workspacewire.ProvideWorkspaceLifecycleStore(member.db)
	container, err := projects.EnsureIndependentCreation(ctx, member.actor)
	require.NoError(t, err)
	require.True(t, container.IndependentMedia)
	require.Equal(t, uuid.Nil, container.CanvasID)
	runtime := canvasfixture.RuntimeClient(t)
	t.Cleanup(func() { _ = runtime.Close() })
	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	server := grpc.NewServer()
	token := uuid.NewString()
	pb.RegisterCanvasLifecycleServer(server, canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(db), token).WithMutations(db, runtime))
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	lifecycle, err := canvaswire.NewLifecycleClient("grpc://"+listener.Addr().String(), token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = lifecycle.Close() })
	boundary := agentwire.NewBoundary(member.db, nil).WithCanvasBindings(lifecycle)
	// Listing the independent conversation before its first canvas is a read.
	// An absent binding is empty only for an authorized member.
	outsider := member.actor
	outsider.ScopeID = uuid.New()
	_, err = lifecycle.ProductionDocuments(ctx, member.db, outsider, container.ID)
	require.Error(t, err)
	before, err := lifecycle.ProductionDocuments(ctx, member.db, member.actor, container.ID)
	require.NoError(t, err)
	require.NotNil(t, before)
	require.Empty(t, before)
	var unbound int64
	require.NoError(t, db.Table("canvas.document").Where("project_id = ?", container.ID).Count(&unbound).Error)
	require.Zero(t, unbound)
	key := uuid.New()
	doc, err := boundary.CreatePersonalCanvas(ctx, member.actor, container.ID, key, "私人分镜")
	require.NoError(t, err)
	require.NotNil(t, doc)
	replay, err := boundary.CreatePersonalCanvas(ctx, member.actor, container.ID, key, "私人分镜")
	require.NoError(t, err)
	require.Equal(t, doc, replay)
	require.NoError(t, boundary.CheckCanvas(ctx, owner.actor, container.ID, *doc))
	var main uuid.UUID
	require.NoError(t, member.db.Raw("SELECT initial_canvas_id FROM workspace.project WHERE id=? AND owner_scope_id=?", container.ID, member.actor.ScopeID).Row().Scan(&main))
	require.NotEqual(t, uuid.Nil, main)
	require.NotEqual(t, main, *doc)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM canvas.document WHERE project_id=?", container.ID).Row().Scan(&count))
	require.Equal(t, 2, count)
	var name string
	require.NoError(t, db.Raw("SELECT name FROM canvas.document WHERE id=?", *doc).Row().Scan(&name))
	require.Equal(t, "对话画布", name)

	// RegisterProject also creates the hidden container's empty primary.
	// Neither the picker nor the first asset page should expose a second work.
	query := canvasapp.NewAssetQuery(pgcanvas.NewAssetStore(owner.db, canvaswire.AssetAuthority).WithInventory(lifecycle))
	page, err := query.List(ctx, owner.actor, canvasapp.AssetListInput{Kind: "canvas", Limit: 1, Sort: "created", Order: "asc"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, *doc, page.Items[0].ID)
	require.Nil(t, page.Next)
	docs, err := lifecycle.ProductionDocuments(ctx, owner.db, owner.actor, container.ID)
	require.NoError(t, err)
	require.Len(t, docs, 1)
	require.Equal(t, *doc, docs[0].ID)
	require.NoError(t, member.db.Exec("UPDATE workspace.team_member SET role='viewer' WHERE user_id=? AND team_id=?", member.actor.ID, team).Error)
	_, err = boundary.CreatePersonalCanvas(ctx, member.actor, container.ID, uuid.New(), "不应写入")
	require.Error(t, err)
	require.NoError(t, db.Raw("SELECT count(*) FROM canvas.document WHERE project_id=?", container.ID).Row().Scan(&count))
	require.Equal(t, 2, count)

	// A previously edited primary is an existing work. It must remain visible
	// and still belong to this project after introducing the list filter.
	state, err := lifecycle.ProductionState(ctx, owner.db, owner.actor, main)
	require.NoError(t, err)
	card := resourceNode("text")
	card.Config.Text = ptr("原画布中已保存的正文")
	_, err = lifecycle.CommitProduction(ctx, owner.db, owner.actor, main, canvasapp.YjsCommandInput{
		CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: state.CommandDocument.Revision,
		ExpectedCommitSeq: &state.CommitSeq,
		Operations:        []canvasdomain.Operation{{Type: "create_node", Node: &card}},
	})
	require.NoError(t, err)
	page, err = query.List(ctx, owner.actor, canvasapp.AssetListInput{Kind: "canvas", Sort: "created", Order: "asc"})
	require.NoError(t, err)
	require.Len(t, page.Items, 2)
	require.Equal(t, main, page.Items[0].ID)
	docs, err = lifecycle.ProductionDocuments(ctx, owner.db, owner.actor, container.ID)
	require.NoError(t, err)
	require.Len(t, docs, 2)
}
