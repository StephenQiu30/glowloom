package app_test

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"
	"google.golang.org/grpc"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/refreshredis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/sessiontoken"
	identitydomain "github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestCanvasCutoverOpensMigratedDocumentInProductBrowser(t *testing.T) {
	sourceDSN := os.Getenv("GLOWLOOM_TEST_CANVAS_CUTOVER_SOURCE_DSN")
	targetDSN := os.Getenv("GLOWLOOM_TEST_CANVAS_CUTOVER_TARGET_DSN")
	chrome := os.Getenv("GLOWLOOM_TEST_CANVAS_BROWSER_EXE")
	redisURL := os.Getenv("GLOWLOOM_TEST_CANVAS_REDIS_URL")
	if sourceDSN == "" || targetDSN == "" || chrome == "" || redisURL == "" {
		t.Skip("set isolated Canvas cutover databases, Redis and Chrome")
	}
	ctx := t.Context()
	tp := noop.NewTracerProvider()
	backend, err := db.Open(ctx, sourceDSN, tp)
	require.NoError(t, err)
	t.Cleanup(func() { _ = backend.Close() })
	canvas, err := db.Open(ctx, targetDSN, tp)
	require.NoError(t, err)
	t.Cleanup(func() { _ = canvas.Close() })
	var sourceName, targetName string
	require.NoError(t, backend.DB.Raw("SELECT current_database()").Row().Scan(&sourceName))
	require.NoError(t, canvas.DB.Raw("SELECT current_database()").Row().Scan(&targetName))
	require.Equal(t, "canvas_cutover_source", sourceName)
	require.Equal(t, "canvas_cutover_target", targetName)

	// Use the fixture project and a new session. The archived session's keys
	// were ephemeral, while the signed-in account owns the migrated document.
	var document, owner uuid.UUID
	var email, title string
	require.NoError(t, backend.DB.Raw(`SELECT p.initial_canvas_id,p.owner_id,u.email_key,n.title
FROM workspace.project p JOIN identity."user" u ON u.id=p.owner_id
JOIN canvas.node n ON n.document_id=p.initial_canvas_id
WHERE u.display_name='Canvas MCP editor' AND NOT n.is_delete ORDER BY n.create_time LIMIT 1`).Row().Scan(&document, &owner, &email, &title))
	require.True(t, strings.HasSuffix(email, "@fixture.invalid"))
	password := uuid.NewString() + "Aa!"
	hash, err := identitydomain.HashPassword(password, "")
	require.NoError(t, err)
	require.NoError(t, backend.DB.Exec(`UPDATE identity."user" SET password_hash=? WHERE id=?`, hash, owner).Error)

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	pub := pem.EncodeToMemory(&pem.Block{Type: "RSA PUBLIC KEY", Bytes: x509.MarshalPKCS1PublicKey(&key.PublicKey)})
	priv := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	codec, err := sessiontoken.New("canvas-fixture", priv, map[string][]byte{"canvas-fixture": pub})
	require.NoError(t, err)
	receipt, err := sessiontoken.NewReceiptProtector(make([]byte, 32))
	require.NoError(t, err)
	redisOpts, err := redis.ParseURL(redisURL)
	require.NoError(t, err)
	cache := redis.NewClient(redisOpts)
	t.Cleanup(func() { _ = cache.Close() })
	coordinator, err := refreshredis.New(cache)
	require.NoError(t, err)
	sessions := identityruntime.SessionDependencies{Tokens: codec, Receipts: receipt, Coordinator: coordinator, RedisClient: cache}

	frontend, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	frontendAddr := frontend.Addr().String()
	origin := "http://" + frontendAddr
	require.NoError(t, frontend.Close())
	cfg := identityfixture.Configure(t, config.Config{
		Env: "local", HTTPAddr: "127.0.0.1:0", PublicOrigin: origin, ObjectStorage: businessUnitStorage(t),
		IdentitySessionV2Enabled: true, IdentityLegacyUpgradeUntil: time.Now().Add(time.Hour),
	})
	runtimeURL := canvasfixture.RuntimeURL(t)
	runtime := yjsruntime.New(runtimeURL, canvasfixture.RuntimeToken)
	cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken = runtimeURL, canvasfixture.RuntimeToken
	backendHandler, err := app.NewBusinessRouter(zap.NewNop(), nil, tp, cfg, backend.DB, businessUnitRegistry(t), sessions)
	require.NoError(t, err)
	backendServer := httptest.NewServer(backendHandler)
	t.Cleanup(backendServer.Close)
	auth, err := identityruntime.NewAuth(backend.DB, cfg, time.Now)
	require.NoError(t, err)
	require.NoError(t, identityruntime.ConfigureSessionSecurity(auth, cfg, sessions))
	authorityListener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	token := uuid.NewString()
	authorityServer := grpc.NewServer()
	canvaspb.RegisterCanvasAuthorityServer(authorityServer, canvaswire.NewAuthorityServer(nil, nil, token, origin).
		WithProjectSocketAuthority(canvaswire.WorkspaceProjectSocketAuthority(backend.DB, identityhttp.NewEmailAuthHandler(auth, origin, false))))
	go func() { _ = authorityServer.Serve(authorityListener) }()
	t.Cleanup(authorityServer.Stop)
	authority, err := canvaswire.NewAuthorityClient("grpc://"+authorityListener.Addr().String(), token)
	require.NoError(t, err)
	t.Cleanup(func() { _ = authority.Close() })
	canvasServer := httptest.NewServer(app.NewIndependentCanvasRouter(ctx, canvas.DB, origin, authority, runtime))
	t.Cleanup(canvasServer.Close)

	_, port, err := net.SplitHostPort(frontendAddr)
	require.NoError(t, err)
	command := exec.CommandContext(ctx, "node", "node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", port)
	command.Cancel = func() error { return command.Process.Signal(syscall.SIGTERM) }
	command.WaitDelay = 5 * time.Second
	command.Dir = "../../../frontend"
	command.Env = append(os.Environ(),
		"GLOWLOOM_BACKEND_ORIGIN="+backendServer.URL,
		"GLOWLOOM_CANVAS_LIVE_ORIGIN="+canvasServer.URL,
		"GLOWLOOM_PUBLIC_ORIGIN="+origin,
		"NEXT_TELEMETRY_DISABLED=1",
	)
	logFile, err := os.CreateTemp(t.TempDir(), "next-*.log")
	require.NoError(t, err)
	defer logFile.Close()
	command.Stdout, command.Stderr = logFile, logFile
	require.NoError(t, command.Start())
	// Cancel Next before waiting on its process. The test context also owns
	// the process if a setup assertion fails.
	t.Cleanup(func() { _ = command.Wait() })
	testURL := origin + "/canvas?canvas_id=" + document.String()
	client := &http.Client{Timeout: 3 * time.Second}
	if !assert.Eventually(t, func() bool {
		response, err := client.Get(testURL)
		if err != nil {
			return false
		}
		_ = response.Body.Close()
		if response.StatusCode != http.StatusOK {
			return false
		}
		session, err := client.Get(origin + "/api/session")
		if err != nil {
			return false
		}
		_ = session.Body.Close()
		return session.StatusCode == http.StatusUnauthorized && strings.Contains(session.Header.Get("Content-Type"), "json")
	}, 45*time.Second, 250*time.Millisecond, "Next did not serve %s", testURL) {
		nextLog, _ := os.ReadFile(logFile.Name())
		t.Fatalf("Next: %s", nextLog)
	}
	browser := exec.CommandContext(ctx, "node", "tests/browser/check-independent-canvas.mjs", chrome, testURL, "product")
	browser.Dir = command.Dir
	browser.Env = append(os.Environ(), "GLOWLOOM_TEST_CANVAS_PRODUCT_EMAIL="+email,
		"GLOWLOOM_TEST_CANVAS_PRODUCT_PASSWORD="+password, "GLOWLOOM_TEST_CANVAS_PRODUCT_NODE="+title)
	output, err := browser.CombinedOutput()
	if err != nil {
		nextLog, _ := os.ReadFile(logFile.Name())
		t.Fatalf("%v\nBrowser: %s\nNext: %s", err, output, nextLog)
	}
	var oldRows, newRows int
	const count = "SELECT count(*) FROM canvas.document WHERE name='浏览器重命名的子画布' AND is_delete"
	require.NoError(t, backend.DB.Raw(count).Scan(&oldRows).Error)
	require.NoError(t, canvas.DB.Raw(count).Scan(&newRows).Error)
	require.Zero(t, oldRows)
	require.Positive(t, newRows)
	t.Log(string(output))
}
