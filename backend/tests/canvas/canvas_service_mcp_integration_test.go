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
	privateRuntime := &pausingCanvasRuntime{
		YjsCommandRuntime: canvasfixture.RuntimeClient(t), prepared: make(chan struct{}), resume: make(chan struct{}),
	}
	// The migration rehearsal needs a source document and a legacy Canvas tool receipt.
	legacy := gin.New()
	legacy.Use(httpapi.Middleware(liveOrigin))
	live := canvaslive.NewHandler(authority.AuthorizeSocket, liveOrigin).WithYjs(canvasapp.NewYjsService(canvasStore(db), privateRuntime))
	live.Register(ctx, legacy.Group("/api"))
	writer := agentwire.NewBoundary(db, nil).WithCanvasRuntime(privateRuntime).WithCanvasNotification(live.Notify)
	writer.Store = writer.Store.ForCanvasGrants()
	legacy.Any("/internal/canvas-mcp", gin.WrapH(agenthttp.NewCanvasServiceMCP(writer.CanvasMCPTools(), authority.ResolveCanvasGrant, writer.AtomicCanvasTool)))
	server := httptest.NewServer(legacy)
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
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/canvases/" + canvasID.String() + "/live?yjs_delta=1"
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
	params := &mcp.CallToolParams{Name: tool, Arguments: map[string]any{"operation_id": operationID, "nodes": []map[string]any{{"ref": "card-1", "kind": "text", "title": "独立服务创建", "text": "可持久化节点"}}}}
	result, err := toolSession.CallTool(ctx, params)
	require.NoError(t, err)
	require.False(t, result.IsError, "%+v", result)
	payload, err := json.Marshal(result.StructuredContent)
	require.NoError(t, err)
	require.Contains(t, string(payload), "created_nodes")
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
	require.Equal(t, joined.State.CommitSeq+1, lateJoin.State.CommitSeq)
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
		output, err := command.CombinedOutput()
		require.NoError(t, err, "%s", output)
		t.Logf("Pi runtime: %s", output)
		piUpdate, _, _, err := readPerformancePacket(runCtx, socket, "yjs_delta")
		require.NoError(t, err)
		require.NotNil(t, piUpdate.Delta)
		require.Contains(t, string(piUpdate.Delta.Updates[0].Document), "Pi 环路节点")
	}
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
