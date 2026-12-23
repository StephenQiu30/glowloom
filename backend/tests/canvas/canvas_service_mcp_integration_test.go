package canvas_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/refreshredis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/sessiontoken"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

type canvasGrantTransport string

func (t canvasGrantTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	req := r.Clone(r.Context())
	req.Header.Set("Authorization", "Bearer "+string(t))
	return http.DefaultTransport.RoundTrip(req)
}

type pausingCanvasRuntime struct {
	canvasapp.YjsCommandRuntime
	pauseNext atomic.Bool
	prepared  chan struct{}
	resume    chan struct{}
}

func (r *pausingCanvasRuntime) Commands(ctx context.Context, state canvasapp.YjsState, id uuid.UUID, projection canvasapp.DocumentDTO) (canvasapp.YjsCandidate, error) {
	candidate, err := r.YjsCommandRuntime.Commands(ctx, state, id, projection)
	if err != nil || !r.pauseNext.Swap(false) {
		return candidate, err
	}
	close(r.prepared)
	select {
	case <-r.resume:
		return candidate, nil
	case <-ctx.Done():
		return candidate, ctx.Err()
	}
}

func canvasAccessFixture(t *testing.T, db *gorm.DB, origin string) (*identity.Auth, identity.AuthResult, identity.Principal) {
	t.Helper()
	redisURL := os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL")
	if redisURL == "" {
		t.Skip("set GLOWLOOM_TEST_CANVAS_REDIS_URL to isolated Redis to test Access and WebSocket")
	}
	cfg := identityfixture.Configure(t, config.Config{Env: "local", PublicOrigin: origin})
	password := uuid.NewString() + "Aa!"
	account := identityfixture.Create(t, db, cfg, "Canvas MCP editor", password)
	auth, err := identityruntime.NewAuth(db, cfg, time.Now)
	require.NoError(t, err)
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	private := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	public := pem.EncodeToMemory(&pem.Block{Type: "RSA PUBLIC KEY", Bytes: x509.MarshalPKCS1PublicKey(&key.PublicKey)})
	signer, err := sessiontoken.New("fixture", private, map[string][]byte{"fixture": public})
	require.NoError(t, err)
	receipts, err := sessiontoken.NewReceiptProtector(make([]byte, 32))
	require.NoError(t, err)
	redisConfig, err := redis.ParseURL(redisURL)
	require.NoError(t, err)
	redisClient := redis.NewClient(redisConfig)
	t.Cleanup(func() { _ = redisClient.Close() })
	coordinator, err := refreshredis.New(redisClient)
	require.NoError(t, err)
	auth.WithSessionSecurity(signer, receipts, coordinator)
	login, err := auth.Login(t.Context(), account.User.Email, password, false)
	require.NoError(t, err)
	require.NotEmpty(t, login.AccessToken)
	actor := identity.Principal{ID: login.User.ID, OrgID: login.User.OrgID, ScopeID: identityfixture.Scope(t, db, login.User.ID), SessionID: login.Session.ID, CredentialEpoch: login.User.SessionEpoch, PlatformEpoch: login.User.PlatformEpoch, PlatformRole: login.User.PlatformRole}
	return auth, login, actor
}

func TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor(t *testing.T) {
	runCanvasMCP(t, false)
}

// Runs the actual Pi producer against local inference and the Canvas service.
func TestLocalCanvasAgent(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_LOCAL_MODEL_ORIGIN") == "" {
		t.Skip("requires a local inference server")
	}
	runCanvasMCP(t, true)
}

func runCanvasMCP(t *testing.T, localModel bool) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	auth, login, actor := canvasAccessFixture(t, db, liveOrigin)
	projects := routerfixture.Workspace(workspacewire.ProvideWorkspaceLifecycleStore(db), db)
	projectKey := uuid.New()
	project, err := workspaceapp.NewCreateProjectCommand(projects, time.Now).ExecuteIdempotent(ctx, actor, projectKey, workspacesource.CreateProjectInput{
		Name: "Canvas MCP acceptance", AspectRatio: "16:9", StyleType: "realistic", RequestID: uuid.NewString(),
	})
	require.NoError(t, err)
	canvasID := project.CanvasID

	boundary := agentwire.NewBoundary(db, nil)
	admission := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte("create cards")), Scope: domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project.ID, CanvasID: &canvasID}}
	require.NoError(t, boundary.Store.AdmitRun(ctx, admission))
	businessToken, authorityToken := uuid.NewString(), uuid.NewString()
	backend := gin.New()
	boundary.BusinessHandler(businessToken).WithCanvasGrantIssuer(boundary.IssueCanvasGrant).Register(backend)
	backendHTTP := httptest.NewServer(backend)
	t.Cleanup(backendHTTP.Close)
	grantBody, err := json.Marshal(map[string]string{"run_id": admission.RootRunID.String()})
	require.NoError(t, err)
	grantReq, err := http.NewRequestWithContext(ctx, http.MethodPost, backendHTTP.URL+"/internal/agent-business/canvas-grants", bytes.NewReader(grantBody))
	require.NoError(t, err)
	grantReq.Header.Set("Authorization", "Bearer "+businessToken)
	grantReq.Header.Set("X-Agent-Audience", "agent-business")
	grantReq.Header.Set("Content-Type", "application/json")
	grantResp, err := backendHTTP.Client().Do(grantReq)
	require.NoError(t, err)
	defer func() { assert.NoError(t, grantResp.Body.Close()) }()
	require.Equal(t, http.StatusOK, grantResp.StatusCode)
	var credential struct {
		GrantID uuid.UUID `json:"grant_id"`
	}
	require.NoError(t, json.NewDecoder(grantResp.Body).Decode(&credential))
	require.NotEqual(t, uuid.Nil, credential.GrantID)
	ordinaryGrant, err := boundary.Store.RegisterGrant(ctx, domain.GrantRequest{RootRunID: admission.RootRunID, SubmissionID: admission.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	require.NotEqual(t, ordinaryGrant.GrantID, credential.GrantID)
	_, err = boundary.Store.ResolveCanvasGrant(ctx, ordinaryGrant.GrantID)
	require.ErrorIs(t, err, domain.ErrGrant)
	canvasGrant, err := boundary.Store.ResolveCanvasGrant(ctx, credential.GrantID)
	require.NoError(t, err)
	_, err = boundary.Store.ValidateGrant(ctx, canvasGrant)
	require.ErrorIs(t, err, domain.ErrGrant)

	lis, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	grpcServer := agentgrpc.NewServer(boundary.Store, businessToken, agentgrpc.WithCanvasAuthority(canvaswire.NewAuthorityServer(boundary.Store, canvaswire.SocketAuthority(db, identityhttp.NewEmailAuthHandler(auth, liveOrigin, false)), authorityToken, liveOrigin)))
	go func() { _ = grpcServer.Serve(lis) }()
	t.Cleanup(grpcServer.Stop)
	authority, err := canvaswire.NewAuthorityClient("grpc://"+lis.Addr().String(), authorityToken)
	require.NoError(t, err)
	t.Cleanup(func() { _ = authority.Close() })
	nodeRuntime := canvasfixture.RuntimeClient(t)
	privateRuntime := &pausingCanvasRuntime{
		YjsCommandRuntime: nodeRuntime, prepared: make(chan struct{}), resume: make(chan struct{}),
	}
	// The migration rehearsal needs a source document and a legacy Canvas tool receipt.
	legacy := gin.New()
	legacy.Use(httpapi.Middleware(liveOrigin))
	live := canvaslive.NewHandler(authority.AuthorizeSocket, liveOrigin).WithYjs(canvasapp.NewYjsService(canvasStore(db), privateRuntime))
	live.WithHocuspocus(nodeRuntime).Register(ctx, legacy.Group("/api"))
	writer := agentwire.NewBoundary(db, nil).WithCanvasRuntime(privateRuntime).WithCanvasNotification(live.Notify)
	writer.Store = writer.Store.ForCanvasGrants()
	var creates, inspections, lookups atomic.Int32
	execute := func(ctx context.Context, name string, input domain.CallInput) (domain.CallReceipt, error) {
		switch name {
		case "create_scene":
			creates.Add(1)
		case "inspect":
			inspections.Add(1)
		}
		return writer.AtomicCanvasTool(ctx, name, input)
	}
	legacy.Any("/internal/canvas-mcp", gin.WrapH(agenthttp.NewCanvasServiceMCP(writer.CanvasMCPTools(), authority.ResolveCanvasGrant, execute,
		func(ctx context.Context, grant domain.Grant, call domain.CallIdentity) (domain.CallReceipt, error) {
			lookups.Add(1)
			return writer.Store.ReadCall(ctx, grant.RootRunID, grant.SubmissionID, call)
		})))
	var dropAck atomic.Bool
	var lostAck atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !dropAck.Load() || r.Method != http.MethodPost || r.URL.Path != "/internal/canvas-mcp" {
			legacy.ServeHTTP(w, r)
			return
		}
		// The actual transaction and notification finish. Only its HTTP response is lost.
		response := httptest.NewRecorder()
		legacy.ServeHTTP(response, r)
		if bytes.Contains(response.Body.Bytes(), []byte("glowloom.dev/receipt")) && dropAck.CompareAndSwap(true, false) {
			lostAck.Store(true)
			http.Error(w, "upstream response lost", http.StatusBadGateway)
			return
		}
		for key, values := range response.Header() {
			w.Header()[key] = values
		}
		w.WriteHeader(response.Code)
		_, _ = w.Write(response.Body.Bytes())
	}))
	t.Cleanup(server.Close)
	cookies := &http.Request{Header: make(http.Header)}
	cookies.Header.Set("Origin", liveOrigin)
	cookies.AddCookie(&http.Cookie{Name: "glowloom_access", Value: login.AccessToken})
	cookies.AddCookie(&http.Cookie{Name: "glowloom_csrf", Value: login.CSRFToken})
	ambiguous := cookies.Clone(ctx)
	ambiguous.Header.Add("Cookie", "glowloom_access=invalid")
	_, _, err = authority.AuthorizeSocket(ctx, ambiguous, canvasID, actor.ScopeID, login.CSRFToken)
	require.ErrorIs(t, err, identity.ErrSessionInvalid)
	wrongAudience, err := canvaswire.NewAuthorityClient("grpc://"+lis.Addr().String(), businessToken)
	require.NoError(t, err)
	t.Cleanup(func() { _ = wrongAudience.Close() })
	_, err = wrongAudience.ResolveCanvasGrant(ctx, credential.GrantID)
	require.Error(t, err)
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/internal/canvases/" + canvasID.String() + "/commands"
	socket := dialCanvasService(ctx, t, wsURL, cookies.Header)
	liveSend(t, socket, map[string]any{"type": "join", "protocol_version": canvasapp.ProtocolVersion, "client_id": uuid.New(), "scope_id": actor.ScopeID, "csrf_token": login.CSRFToken})
	joined := readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "yjs_snapshot" })
	require.Zero(t, joined.State.CommitSeq)

	toolSession, err := mcp.NewClient(&mcp.Implementation{Name: "agent-integration", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/internal/canvas-mcp", HTTPClient: &http.Client{Transport: canvasGrantTransport(credential.GrantID.String())}, DisableStandaloneSSE: true}, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = toolSession.Close() })
	tools, err := toolSession.ListTools(ctx, nil)
	require.NoError(t, err)
	require.Len(t, tools.Tools, 5)
	var tool string
	for _, entry := range tools.Tools {
		if entry.Name == "create_scene" {
			tool = entry.Name
		}
	}
	require.Equal(t, "create_scene", tool)
	operationID := uuid.NewString()
	seed := "可持久化节点"
	if localModel {
		seed = "连戏道具：蓝伞。两张卡都要原样写出这两个字。"
	}
	params := &mcp.CallToolParams{Name: tool, Arguments: map[string]any{"operation_id": operationID, "nodes": []map[string]any{{"ref": "card-1", "kind": "text", "title": "独立服务创建", "text": seed}}}}
	result, err := toolSession.CallTool(ctx, params)
	require.NoError(t, err)
	require.False(t, result.IsError, "%+v", result)
	payload, err := json.Marshal(result.StructuredContent)
	require.NoError(t, err)
	require.Contains(t, string(payload), "created_nodes")
	// Query only the original receipt, fenced by the current grant and input digest.
	rawInput, err := json.Marshal(params.Arguments)
	require.NoError(t, err)
	uri := "glowloom://canvas/receipts/" + operationID + "/" + domain.Hash(rawInput)
	original, err := toolSession.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri})
	require.NoError(t, err)
	require.Len(t, original.Contents, 1)
	var recovered domain.CallReceipt
	require.NoError(t, json.Unmarshal([]byte(original.Contents[0].Text), &recovered))
	require.Equal(t, operationID, recovered.Call.CallID)
	require.Equal(t, admission.RootRunID, recovered.RootRunID)
	require.NotEqual(t, uuid.Nil, recovered.ReceiptID)
	require.JSONEq(t, string(payload), string(recovered.Result))
	_, err = toolSession.ReadResource(ctx, &mcp.ReadResourceParams{URI: "glowloom://canvas/receipts/" + operationID + "/" + strings.Repeat("0", 64)})
	require.Error(t, err)
	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	update, _, _, err := readPerformancePacket(readCtx, socket, "yjs_delta")
	require.NoError(t, err)
	require.NotNil(t, update.Delta)
	require.Equal(t, joined.State.CommitSeq+1, update.Delta.Updates[0].CommitSeq)
	require.Contains(t, string(update.Delta.Updates[0].Document), "独立服务创建")
	wrongTarget, err := toolSession.CallTool(ctx, &mcp.CallToolParams{Name: tool, Arguments: map[string]any{
		"canvas_id": uuid.NewString(), "operation_id": uuid.NewString(),
		"nodes": []map[string]any{{"ref": "other", "kind": "text", "title": "越权节点", "text": "禁止写入"}},
	}})
	require.NoError(t, err)
	require.True(t, wrongTarget.IsError)
	stored, err := canvasapp.NewService(canvasStore(db)).Get(ctx, actor, canvasID)
	require.NoError(t, err)
	require.Len(t, stored.Nodes, 1)
	first := stored.Nodes[0]
	require.NotNil(t, first.Width)
	require.NotNil(t, first.Height)
	require.Equal(t, []float64{80, 80, 320, 320}, []float64{first.X, first.Y, *first.Width, *first.Height})
	duplicate, err := toolSession.CallTool(ctx, params)
	require.NoError(t, err)
	require.Equal(t, result.StructuredContent, duplicate.StructuredContent)
	changed, err := toolSession.CallTool(ctx, &mcp.CallToolParams{Name: tool, Arguments: map[string]any{
		"operation_id": operationID,
		"nodes":        []map[string]any{{"ref": "card-1", "kind": "text", "title": "改写同一调用", "text": "不得写入"}},
	}})
	require.NoError(t, err)
	require.True(t, changed.IsError)
	lateSocket := dialCanvasService(ctx, t, wsURL, cookies.Header)
	liveSend(t, lateSocket, map[string]any{"type": "join", "protocol_version": canvasapp.ProtocolVersion, "client_id": uuid.New(), "scope_id": actor.ScopeID, "csrf_token": login.CSRFToken})
	lateJoin := readYjsUntil(t, lateSocket, func(packet yjsPacket) bool { return packet.Type == "yjs_snapshot" })
	require.Len(t, lateJoin.State.Document.Nodes, 1)
	require.Equal(t, "独立服务创建", lateJoin.State.Document.Nodes[0].Title)
	snapshot := lateJoin.State.Document.Nodes[0]
	require.Equal(t, first.Width, snapshot.Width)
	require.Equal(t, first.Height, snapshot.Height)
	require.Equal(t, first.X, snapshot.X)
	require.Equal(t, first.Y, snapshot.Y)
	require.Equal(t, joined.State.CommitSeq+1, lateJoin.State.CommitSeq)
	if localModel {
		creates.Store(0)
		inspections.Store(0)
		lookups.Store(0)
		dropAck.Store(true)
		const goal = "先读取当前画布，保留已有节点。为一场雨夜的告别新增两张文字分镜卡，必须一次批量写入画布。第一张标题为候车亭，第二张标题为末班车。分别写原创的画面、景别与人物动作，两镜都必须原样写出原卡指定的连戏道具，包括颜色。只做文字，不生成媒体。写入后简短汇报。"
		runCtx, stop := context.WithTimeout(ctx, 3*time.Minute)
		defer stop()
		command := exec.CommandContext(runCtx, "node", "tests/local-canvas-agent.mjs")
		command.Dir = "../../../agent"
		command.Env = []string{
			"PATH=" + os.Getenv("PATH"),
			"GLOWLOOM_TEST_LOCAL_MODEL_ORIGIN=" + os.Getenv("GLOWLOOM_TEST_LOCAL_MODEL_ORIGIN"),
			"GLOWLOOM_TEST_LOCAL_MODEL=" + os.Getenv("GLOWLOOM_TEST_LOCAL_MODEL"),
			"GLOWLOOM_TEST_ACTOR=" + actor.ID.String(),
			"GLOWLOOM_TEST_SCOPE=" + actor.ScopeID.String(),
			"GLOWLOOM_TEST_ORG=" + actor.OrgID.String(),
			"GLOWLOOM_TEST_PROJECT=" + admission.Scope.ProjectID.String(),
			"GLOWLOOM_TEST_CANVAS_GOAL=" + goal,
			"GLOWLOOM_TEST_CANVAS_AUTO_SKILL=" + os.Getenv("GLOWLOOM_TEST_CANVAS_AUTO_SKILL"),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN=" + server.URL,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS=" + backendHTTP.URL,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN=" + admission.RootRunID.String(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_ID=" + canvasID.String(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN=" + businessToken,
		}
		// A real editor keeps reading while the model is working, including ping frames.
		require.NoError(t, lateSocket.CloseNow())
		var notification performancePacket
		var readDeltaErr error
		readDone := make(chan struct{})
		go func() {
			defer close(readDone)
			notification, _, _, readDeltaErr = readPerformancePacket(runCtx, socket, "yjs_delta")
			if readDeltaErr == nil {
				_ = socket.CloseNow()
			}
		}()
		output, err := command.CombinedOutput()
		t.Logf("local agent\n%s", output)
		doc, readErr := canvasapp.NewService(canvasStore(db)).Get(ctx, actor, canvasID)
		require.NoError(t, readErr)
		t.Logf("dropped_write_ack=%v creates=%d inspections=%d receipt_lookups=%d", lostAck.Load(), creates.Load(), inspections.Load(), lookups.Load())
		commit := checkAgentCanvas(t, db, admission.RootRunID, operationID, stored.Nodes[0], doc, err)
		require.True(t, lostAck.Load())
		require.EqualValues(t, 1, creates.Load())
		require.GreaterOrEqual(t, inspections.Load(), int32(2))
		require.GreaterOrEqual(t, lookups.Load(), int32(2))
		select {
		case <-readDone:
			require.NoError(t, readDeltaErr)
		case <-time.After(5 * time.Second):
			t.Fatal("editor did not receive the committed batch")
		}
		require.NotNil(t, notification.Delta)
		require.Len(t, notification.Delta.Updates, 1)
		change := notification.Delta.Updates[0]
		t.Logf("editor commit=%v", change.CommitSeq)
		require.Equal(t, commit, int64(change.CommitSeq))
		require.Equal(t, lateJoin.State.CommitSeq+1, change.CommitSeq)
		for _, title := range []string{"候车亭", "末班车"} {
			assert.Contains(t, string(change.Document), title)
		}
		return
	}
	if os.Getenv("GLOWLOOM_TEST_CANVAS_AGENT_LOOP") == "1" {
		runCtx, stop := context.WithTimeout(ctx, 30*time.Second)
		defer stop()
		command := exec.CommandContext(runCtx, "pnpm", "test", "--runTestsByPath", "tests/pi-runtime.test.ts", "-t", "calls the isolated Canvas MCP")
		command.Dir = "../../../agent"
		command.Env = append(os.Environ(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_ORIGIN="+server.URL,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_BUSINESS="+backendHTTP.URL,
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_RUN="+admission.RootRunID.String(),
			"GLOWLOOM_TEST_INDEPENDENT_CANVAS_TOKEN="+businessToken,
		)
		// The editor must read control frames while Pi runs. Multiple ordered
		// commits can arrive in one delta when the subscriber catches up.
		require.NoError(t, lateSocket.CloseNow())
		var packets []performancePacket
		var readErr error
		readDone := make(chan struct{})
		go func() {
			defer close(readDone)
			for n := 0; n < 2; {
				packet, _, _, err := readPerformancePacket(runCtx, socket, "yjs_delta")
				if err != nil || packet.Delta == nil || len(packet.Delta.Updates) == 0 {
					readErr = err
					return
				}
				packets = append(packets, packet)
				n += len(packet.Delta.Updates)
			}
		}()
		output, err := command.CombinedOutput()
		if err != nil {
			stop()
		}
		<-readDone
		require.NoError(t, err, "%s", output)
		t.Logf("Pi runtime: %s", output)
		require.NoError(t, readErr)
		expected := []string{"Pi 环路节点", "在原卡续写第二镜"}
		seen := 0
		for _, packet := range packets {
			for _, change := range packet.Delta.Updates {
				require.Less(t, seen, len(expected))
				require.Equal(t, lateJoin.State.CommitSeq+canvasapp.Revision(seen+1), change.CommitSeq)
				require.Contains(t, string(change.Document), expected[seen])
				seen++
			}
		}
		require.Equal(t, len(expected), seen, "both Pi edits must reach the live editor")
		appended, err := canvasapp.NewService(canvasStore(db)).Get(ctx, actor, canvasID)
		require.NoError(t, err)
		require.Len(t, appended.Nodes, 2)
		for _, node := range appended.Nodes {
			if node.ID == first.ID {
				require.Equal(t, first.X, node.X)
				require.Equal(t, first.Y, node.Y)
				continue
			}
			require.Equal(t, "Pi 环路节点", node.Title)
			require.NotNil(t, node.Config.Composer)
			require.Equal(t, "在原卡续写第二镜", node.Config.Composer.Document.Content[0].Content[0].Text)
			require.Equal(t, first.X+*first.Width+120, node.X)
			require.Equal(t, first.Y, node.Y)
		}
	}
	checkCanvasBatchLayout(t, toolSession, canvasapp.NewService(canvasStore(db)), actor, canvasID)
	require.NoError(t, db.Exec(`UPDATE agent_business.execution_grant SET expires_at=now()-interval '1 second' WHERE grant_id=?`, credential.GrantID).Error)
	reissued, err := boundary.IssueCanvasGrant(ctx, admission.RootRunID)
	require.NoError(t, err)
	require.NotEqual(t, credential.GrantID, reissued.GrantID)
	_, err = authority.ResolveCanvasGrant(ctx, credential.GrantID)
	require.Error(t, err)
	_, err = authority.ResolveCanvasGrant(ctx, reissued.GrantID)
	require.NoError(t, err)
	secondSession, err := mcp.NewClient(&mcp.Implementation{Name: "agent-integration", Version: "1"}, nil).Connect(ctx, &mcp.StreamableClientTransport{Endpoint: server.URL + "/internal/canvas-mcp", HTTPClient: &http.Client{Transport: canvasGrantTransport(reissued.GrantID.String())}, DisableStandaloneSSE: true}, nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = secondSession.Close() })
	beforeRevoke, err := canvasapp.NewService(canvasStore(db)).Get(ctx, actor, canvasID)
	require.NoError(t, err)
	privateRuntime.pauseNext.Store(true)
	type callOutcome struct {
		result *mcp.CallToolResult
		err    error
	}
	outcome := make(chan callOutcome, 1)
	inFlightCtx, finishCall := context.WithTimeout(ctx, 5*time.Second)
	defer finishCall()
	go func() {
		candidate, callErr := secondSession.CallTool(inFlightCtx, &mcp.CallToolParams{Name: tool, Arguments: map[string]any{
			"operation_id": uuid.NewString(), "nodes": []map[string]any{{"ref": "in-flight", "kind": "text", "title": "撤权后禁止提交", "text": "禁止写入"}},
		}})
		outcome <- callOutcome{candidate, callErr}
	}()
	select {
	case <-privateRuntime.prepared:
	case early := <-outcome:
		t.Fatalf("tool returned before reaching the commit boundary: %+v", early)
	case <-inFlightCtx.Done():
		t.Fatal(inFlightCtx.Err())
	}
	require.NoError(t, db.Exec(`UPDATE agent_business.run_authorization SET barrier=true,authorization_revision=authorization_revision+1 WHERE root_run_id=?`, admission.RootRunID).Error)
	close(privateRuntime.resume)
	select {
	case rejected := <-outcome:
		require.NoError(t, rejected.err)
		require.True(t, rejected.result.IsError)
	case <-inFlightCtx.Done():
		t.Fatal(inFlightCtx.Err())
	}
	afterRevoke, err := canvasapp.NewService(canvasStore(db)).Get(ctx, actor, canvasID)
	require.NoError(t, err)
	require.Equal(t, beforeRevoke.Revision, afterRevoke.Revision)
	require.Len(t, afterRevoke.Nodes, len(beforeRevoke.Nodes))
	_, err = authority.ResolveCanvasGrant(ctx, reissued.GrantID)
	require.Error(t, err)
	_, err = toolSession.CallTool(ctx, params)
	require.Error(t, err)
	require.NoError(t, db.Exec(`UPDATE identity.user_session SET revoked_at=now() WHERE id=?`, login.Session.ID).Error)
	liveSend(t, socket, map[string]any{"type": "sync"})
	rejected := readYjsUntil(t, socket, func(packet yjsPacket) bool { return packet.Type == "error" })
	require.Equal(t, http.StatusUnauthorized, rejected.Status)
	require.Equal(t, "session_invalid", rejected.Code)
}

func checkCanvasBatchLayout(t *testing.T, session *mcp.ClientSession, service *canvasapp.Service, actor identity.Principal, id uuid.UUID) {
	t.Helper()
	ctx := t.Context()
	before, err := service.Get(ctx, actor, id)
	require.NoError(t, err)
	params := &mcp.CallToolParams{Name: "create_scene", Arguments: map[string]any{
		"operation_id": uuid.NewString(), "placement": "origin", "columns": 2,
		"nodes": []map[string]any{
			{"ref": "a", "kind": "text", "title": "左上", "text": "一"},
			{"ref": "b", "kind": "text", "title": "右上", "text": "二", "height": 420},
			{"ref": "c", "kind": "text", "title": "左下", "text": "三", "width": 552},
			{"ref": "d", "kind": "text", "title": "右下", "text": "四"},
		},
	}}
	created, err := session.CallTool(ctx, params)
	require.NoError(t, err)
	require.False(t, created.IsError, "%+v", created.Content)
	replay, err := session.CallTool(ctx, params)
	require.NoError(t, err)
	require.Equal(t, created.StructuredContent, replay.StructuredContent)
	after, err := service.Get(ctx, actor, id)
	require.NoError(t, err)
	require.Len(t, after.Nodes, len(before.Nodes)+4)
	byTitle := make(map[string]canvasdomain.Node)
	for _, n := range after.Nodes {
		byTitle[n.Title] = n
	}
	for _, n := range before.Nodes {
		require.Equal(t, n, byTitle[n.Title])
		require.NotNil(t, n.Height)
		require.Greater(t, byTitle["左上"].Y, n.Y+*n.Height)
	}
	a, b, c, d := byTitle["左上"], byTitle["右上"], byTitle["左下"], byTitle["右下"]
	require.Equal(t, a.Y, b.Y)
	require.Equal(t, c.Y, d.Y)
	require.Equal(t, a.X, c.X)
	require.Equal(t, b.X, d.X)
	require.NotNil(t, c.Width)
	require.NotNil(t, b.Height)
	require.Equal(t, 552.0, *c.Width)
	require.Equal(t, 420.0, *b.Height)
	require.Equal(t, a.X+*c.Width+60, b.X)
	require.Equal(t, b.Y+*b.Height+60, c.Y)
}

func checkAgentCanvas(t *testing.T, db *gorm.DB, runID uuid.UUID, operationID string, original canvasdomain.Node, doc canvasdomain.Document, commandErr error) int64 {
	t.Helper()
	var receipts []struct {
		CallID     string
		ReceiptID  uuid.UUID
		Status     string
		Created    int
		CommitSeq  int64
		CostMicros int64
	}
	require.NoError(t, db.WithContext(t.Context()).Raw(`SELECT call_id, receipt_id, status, (result->>'created_count')::int AS created,
			(result->>'commit_seq')::bigint AS commit_seq, cost_micros
			FROM agent_business.call_receipt WHERE root_run_id=? AND name='create_scene' AND call_id<>?`, runID, operationID).Scan(&receipts).Error)
	t.Logf("run=%s canvas=%s persisted_nodes=%d receipts=%+v", runID, doc.ID, len(doc.Nodes), receipts)
	got := make(map[string]string)
	originalFound := false
	for _, node := range doc.Nodes {
		if node.ID == original.ID {
			originalFound = true
			require.Equal(t, original.Title, node.Title)
			require.Equal(t, original.Config, node.Config)
			continue
		}
		require.NotNil(t, node.Config.Composer)
		var body strings.Builder
		for _, paragraph := range node.Config.Composer.Document.Content {
			for _, span := range paragraph.Content {
				body.WriteString(span.Text)
			}
			body.WriteByte('\n')
		}
		got[node.Title] = strings.TrimSpace(body.String())
		t.Logf("node=%s title=%s text=%q", node.ID, node.Title, got[node.Title])
	}
	require.NoError(t, commandErr)
	require.Len(t, receipts, 1)
	require.Equal(t, "completed", receipts[0].Status)
	require.Equal(t, 2, receipts[0].Created)
	require.Zero(t, receipts[0].CostMicros)
	require.Len(t, doc.Nodes, 3)
	require.True(t, originalFound)
	for _, title := range []string{"候车亭", "末班车"} {
		assert.Contains(t, got[title], "蓝伞")
	}
	return receipts[0].CommitSeq
}
