package app_test

import (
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
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	copywire "github.com/StephenQiu30/glowloom-server/backend/internal/app/projectcopy"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/refreshredis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/sessiontoken"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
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
	var document, owner, creationRequest uuid.UUID
	var email, title string
	require.NoError(t, backend.DB.Raw(`SELECT p.initial_canvas_id,p.owner_id,u.email_key,n.title,r.idem_key
FROM workspace.project p JOIN identity."user" u ON u.id=p.owner_id
JOIN workspace.project_creation_receipt r ON r.project_id=p.id AND r.actor_id=u.id
JOIN canvas.node n ON n.document_id=p.initial_canvas_id
WHERE u.display_name='Canvas MCP editor' AND NOT n.is_delete ORDER BY n.create_time LIMIT 1`).Row().Scan(&document, &owner, &email, &title, &creationRequest))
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
	lifecycleListener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken = "grpc://"+lifecycleListener.Addr().String(), uuid.NewString()
	lifecycleStore := pgcanvas.NewServiceLifecycle(canvas.DB)
	lifecycleServer := grpc.NewServer()
	canvaspb.RegisterCanvasLifecycleServer(lifecycleServer, canvaswire.NewLifecycleServer(lifecycleStore, cfg.CanvasServiceToken).WithMutations(canvas.DB, runtime))
	go func() { _ = lifecycleServer.Serve(lifecycleListener) }()
	t.Cleanup(lifecycleServer.Stop)
	team, sharedCanvas := seedProductCanvasInvitation(t, backend.DB, lifecycleStore, owner)
	// The fixture databases and synthetic account were checked above. Make
	// every accidental legacy Canvas access fail throughout the product flow.
	require.NoError(t, backend.DB.Exec("ALTER SCHEMA canvas RENAME TO archived_cutover_canvas").Error)
	t.Cleanup(func() {
		require.NoError(t, backend.DB.Exec("ALTER SCHEMA archived_cutover_canvas RENAME TO canvas").Error)
	})
	recipientPassword := uuid.NewString() + "Aa!"
	recipient := identityfixture.Create(t, backend.DB, cfg, "Canvas product invitation recipient", recipientPassword)
	backendHandler, err := app.NewBusinessRouter(zap.NewNop(), nil, tp, cfg, backend.DB, businessUnitRegistry(t), sessions, ctx)
	require.NoError(t, err)
	for _, route := range backendHandler.Routes() {
		switch route.Path {
		case "/api/canvas-locations/:id", "/api/projects/:pid/canvases", "/api/canvases/:id", "/api/canvases/:id/live", "/api/canvases/:id/assistant-sessions", "/internal/canvas-mcp":
			t.Fatalf("Backend still serves %s %s in independent mode", route.Method, route.Path)
		}
	}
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
		WithMediaFacts(backend.DB).WithProjectSocketAuthority(canvaswire.WorkspaceProjectSocketAuthority(backend.DB, identityhttp.NewEmailAuthHandler(auth, origin, false))))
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
	defer func() { assert.NoError(t, logFile.Close()) }()
	command.Stdout, command.Stderr = logFile, logFile
	require.NoError(t, command.Start())
	// Cancel Next before waiting on its process. The test context also owns
	// the process if a setup assertion fails.
	t.Cleanup(func() { _ = command.Wait() })
	testURL := origin + "/canvas?canvas_id=" + document.String()
	client := &http.Client{Timeout: 3 * time.Second}
	check := func(url string, status int, requireJSON bool) bool {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return false
		}
		response, err := client.Do(request)
		if err != nil {
			return false
		}
		closeErr := response.Body.Close()
		return closeErr == nil && response.StatusCode == status &&
			(!requireJSON || strings.Contains(response.Header.Get("Content-Type"), "json"))
	}
	if !assert.Eventually(t, func() bool {
		return check(testURL, http.StatusOK, false) &&
			check(origin+"/api/session", http.StatusUnauthorized, true)
	}, 45*time.Second, 250*time.Millisecond, "Next did not serve %s", testURL) {
		nextLog, _ := os.ReadFile(logFile.Name())
		t.Fatalf("Next: %s", nextLog)
	}
	videoDoc, videoNode := seedVideoReference(t, backend.DB, canvas.DB, document, owner)
	browser := exec.CommandContext(ctx, "node", "tests/browser/check-independent-canvas.mjs", chrome, testURL, "product")
	browser.Dir = command.Dir
	seedKey := uuid.NewString()
	browser.Env = append(os.Environ(), "GLOWLOOM_TEST_ASSET_KEY="+seedKey, "GLOWLOOM_TEST_VIDEO_DOCUMENT="+videoDoc.String(), "GLOWLOOM_TEST_CANVAS_PRODUCT_EMAIL="+email,
		"GLOWLOOM_TEST_CANVAS_PRODUCT_PASSWORD="+password, "GLOWLOOM_TEST_CANVAS_PRODUCT_NODE="+title,
		"GLOWLOOM_TEST_CANVAS_PRODUCT_CREATION_REQUEST="+creationRequest.String(),
		"GLOWLOOM_TEST_CANVAS_INVITATION_DOCUMENT="+sharedCanvas.String(),
		"GLOWLOOM_TEST_CANVAS_INVITATION_EMAIL="+recipient.User.Email,
		"GLOWLOOM_TEST_CANVAS_INVITATION_PASSWORD="+recipientPassword)
	output, err := browser.CombinedOutput()
	if err != nil {
		nextLog, _ := os.ReadFile(logFile.Name())
		t.Fatalf("%v\nBrowser: %s\nNext: %s", err, output, nextLog)
	}
	var disconnected bool
	require.NoError(t, canvas.DB.Raw(`SELECT NOT EXISTS (SELECT 1 FROM canvas.edge WHERE document_id=? AND NOT is_delete)
 AND EXISTS (SELECT 1 FROM canvas.node WHERE id=? AND NOT is_delete AND input_revision>1 AND config#>'{draft,composer,references}'='[]'::jsonb AND config#>>'{draft,composer,document,content,0,content,0,text}'='镜头向前移动')`, videoDoc, videoNode).Row().Scan(&disconnected))
	require.True(t, disconnected)
	var oldRows, newRows int
	const count = "SELECT count(*) FROM canvas.document WHERE name='浏览器重命名的子画布' AND is_delete"
	require.NoError(t, backend.DB.Raw(strings.Replace(count, "canvas.document", "archived_cutover_canvas.document", 1)).Scan(&oldRows).Error)
	require.NoError(t, canvas.DB.Raw(count).Scan(&newRows).Error)
	require.Zero(t, oldRows)
	require.Positive(t, newRows)
	var accepted bool
	require.NoError(t, backend.DB.Raw(`SELECT EXISTS(
SELECT 1 FROM identity.invitation i JOIN workspace.team_member m ON m.team_id=i.team_id AND m.user_id=i.accepted_user_id
WHERE i.canvas_id=? AND i.team_id=? AND i.accepted_user_id=? AND i.status='accepted' AND m.status='active'
)`, sharedCanvas, team, recipient.User.ID).Row().Scan(&accepted))
	require.True(t, accepted)
	t.Log(string(output))

	// Even while the archived data is still present, service loss must fail closed.
	var scope uuid.UUID
	require.NoError(t, backend.DB.Raw(`SELECT owner_scope_id FROM workspace.project WHERE initial_canvas_id=?`, document).Row().Scan(&scope))
	lifecycleClient, err := canvaswire.NewLifecycleClient(cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, lifecycleClient.Close()) })
	var project uuid.UUID
	source := promptdomain.InputSource{Kind: "canvas_input", CanvasID: videoDoc, NodeID: videoNode}
	require.NoError(t, canvas.DB.Raw(`SELECT d.project_id,d.revision,n.input_revision FROM canvas.document d JOIN canvas.node n ON n.document_id=d.id WHERE d.id=? AND n.id=?`, videoDoc, videoNode).Row().Scan(&project, &source.CanvasRevision, &source.InputRevision))
	inputs := lifecycleClient.GenerationInputs(scope)
	quote, err := inputs.ReadCanvasInput(ctx, project, source, promptapp.MatchCanvasRevision)
	require.NoError(t, err)
	version, err := lifecycleClient.NodeVersion(ctx, scope, project, videoDoc, videoNode, source.CanvasRevision)
	require.NoError(t, err)
	require.Equal(t, quote.ContentVersion, version)
	require.Error(t, lifecycleClient.GenerationInputs(uuid.New()).CheckCanvasInputOwner(ctx, project, source.Owner()))
	require.Error(t, inputs.CheckCanvasInputOwner(ctx, uuid.New(), source.Owner()))
	source.CanvasRevision--
	_, err = inputs.ReadCanvasInput(ctx, project, source, promptapp.MatchCanvasRevision)
	require.Error(t, err)
	_, err = inputs.ReadCanvasInput(ctx, project, source, promptapp.MatchInputRevision)
	require.NoError(t, err)
	source.InputRevision--
	_, err = inputs.ReadCanvasInput(ctx, project, source, promptapp.MatchInputRevision)
	require.Error(t, err)
	var copyID uuid.UUID
	copyActor := identity.Principal{ID: owner, ScopeID: scope}
	require.NoError(t, backend.DB.Raw("SELECT id,org_id FROM workspace.project_copy_job WHERE actor_id=? AND owner_scope_id=? AND target_name=?", owner, scope, "复制"+seedKey[:8]).Row().Scan(&copyID, &copyActor.OrgID))
	worker, _ := copywire.ProvideProjectCopyWorker(backend.DB, businessUnitRegistry(t), lifecycleClient)
	job, err := worker.Execute(ctx, workspaceapp.ProjectCopyWorkID{OrgID: copyActor.OrgID, JobID: copyID, WorkerID: uuid.New()})
	require.NoError(t, err)
	require.Equal(t, "succeeded", job.Status, job.FailureCode)
	var primary uuid.UUID
	require.NoError(t, backend.DB.Raw("SELECT initial_canvas_id FROM workspace.project WHERE id=? AND NOT independent_canvas", job.TargetProjectID).Row().Scan(&primary))
	exists, err := lifecycleClient.HasDocument(ctx, job.TargetProjectID, scope, primary)
	require.NoError(t, err)
	require.True(t, exists)
	require.NoError(t, backend.DB.Exec(`WITH expired AS (
 UPDATE workspace.project SET revision=revision+1,is_delete=true,delete_time=now()-interval '31 days',purge_after=now()-interval '1 day'
 WHERE id=? AND NOT is_delete RETURNING id,org_id,owner_scope_id,revision,purge_after)
 INSERT INTO workspace.project_retention_job(project_id,org_id,owner_scope_id,deleted_revision,purge_after)
 SELECT * FROM expired`, job.TargetProjectID).Error)
	require.NoError(t, backend.DB.Transaction(func(tx *gorm.DB) error {
		return lifecycleClient.ExpiredProjects(tx).ClearProjectContent(ctx, job.TargetProjectID)
	}))
	require.NoError(t, backend.DB.Transaction(func(tx *gorm.DB) error {
		return lifecycleClient.ExpiredProjects(tx).ClearProjectContent(ctx, job.TargetProjectID)
	}))
	exists, err = lifecycleClient.HasDocument(ctx, job.TargetProjectID, scope, primary)
	require.NoError(t, err)
	require.False(t, exists)
	var remaining int
	require.NoError(t, canvas.DB.Raw("SELECT count(*) FROM canvas.node WHERE document_id=?", primary).Row().Scan(&remaining))
	require.Zero(t, remaining)
	actor := identity.Principal{ID: owner, ScopeID: scope}
	state, err := lifecycleClient.ProductionState(ctx, backend.DB, actor, videoDoc)
	require.NoError(t, err)
	require.Equal(t, project, state.CommandDocument.ProjectID)
	require.True(t, state.Document.Permissions.Write)
	documents, err := lifecycleClient.ProductionDocuments(ctx, backend.DB, actor, project)
	require.NoError(t, err)
	require.NotEmpty(t, documents)
	shotID := uuid.New()
	text := "景别：全景\n对白：继续向前"
	width, height := 380.0, 240.0
	var imageID, assetID uuid.UUID
	require.NoError(t, canvas.DB.Raw("SELECT id,ref_id FROM canvas.node WHERE document_id=? AND node_type='image' AND NOT is_delete", videoDoc).Row().Scan(&imageID, &assetID))
	cmd := canvasapp.YjsCommandInput{CommandID: uuid.New(), SessionID: uuid.New(), ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq, Operations: []graph.Operation{
		{Type: graph.OperationCreateNode, Node: &graph.Node{ID: shotID, Title: "分镜 · 全景", NodeType: graph.NodeTypeText, NodeAction: graph.NodeActionResource, X: 980, Y: 80, Width: &width, Height: &height, Config: graph.NodeConfig{Text: &text}}},
	}}
	commandReceipt, err := lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, cmd)
	require.NoError(t, err)
	require.Equal(t, canvasapp.YjsReceiptStatusAccepted, commandReceipt.Status)
	commandAccepted, err := lifecycleClient.ProductionAccepted(ctx, backend.DB, owner, videoDoc, cmd.SessionID, cmd.CommandID)
	require.NoError(t, err)
	require.True(t, commandAccepted)
	again, err := lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, cmd)
	require.NoError(t, err)
	require.Equal(t, commandReceipt.CommitSeq, again.CommitSeq)
	cmd.Operations[0].Node.Title = "不同输入"
	_, err = lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, cmd)
	require.ErrorIs(t, err, canvasapp.ErrYjsContention)
	cmd.CommandID = uuid.New()
	_, err = lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, cmd)
	require.ErrorIs(t, err, canvasapp.ErrYjsContention)
	updated, err := lifecycleClient.ProductionState(ctx, backend.DB, actor, videoDoc)
	require.NoError(t, err)
	require.Equal(t, commandReceipt.CommitSeq, updated.CommitSeq)
	var shotText string
	require.NoError(t, canvas.DB.Raw("SELECT (config#>>'{composer,document,content,0,content,0,text}') || chr(10) || (config#>>'{composer,document,content,1,content,0,text}') FROM canvas.node WHERE id=? AND document_id=?", shotID, videoDoc).Row().Scan(&shotText))
	require.Equal(t, text, shotText)
	live, err := lifecycleClient.LiveGoalNode(ctx, project, videoDoc, shotID, updated.CommandDocument.Revision)
	require.NoError(t, err)
	require.True(t, live)
	replace := canvasapp.YjsCommandInput{CommandID: uuid.New(), SessionID: cmd.SessionID, ExpectedRevision: updated.CommandDocument.Revision, ExpectedCommitSeq: &updated.CommitSeq, Operations: []graph.Operation{{Type: "replace_media", NodeID: imageID, ExpectedMediaRef: &graph.MediaRef{AssetID: assetID}, NewMediaRef: &graph.MediaRef{Empty: true}}}}
	hasEditor := true
	original, err := json.Marshal(graph.EditorConfig{SchemaVersion: 1, Files: []graph.EditorFileReference{{ReferenceKey: "image-file", FileID: assetID, Version: "1", Purpose: "CONTENT"}}})
	require.NoError(t, err)
	empty, err := json.Marshal(graph.EditorConfig{SchemaVersion: 1})
	require.NoError(t, err)
	replace.Operations = append([]graph.Operation{{Type: "set", NodeID: imageID, Path: []string{"config", "editor"}, ExpectedExists: &hasEditor, Expected: original, Value: empty}}, replace.Operations...)
	cleared, err := lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, replace)
	require.NoError(t, err)
	replace.CommandID = uuid.New()
	replace.ExpectedRevision = int64(cleared.ContentRevision)
	replace.ExpectedCommitSeq = &cleared.CommitSeq
	replace.Operations[1].ExpectedMediaRef, replace.Operations[1].NewMediaRef = replace.Operations[1].NewMediaRef, replace.Operations[1].ExpectedMediaRef
	replace.Operations[0].Expected, replace.Operations[0].Value = empty, original
	restored, err := lifecycleClient.CommitProduction(ctx, backend.DB, actor, videoDoc, replace)
	require.NoError(t, err)
	require.Equal(t, canvasapp.YjsReceiptStatusAccepted, restored.Status)
	var restoredID uuid.UUID
	require.NoError(t, canvas.DB.Raw("SELECT ref_id FROM canvas.node WHERE id=? AND document_id=?", imageID, videoDoc).Row().Scan(&restoredID))
	require.Equal(t, assetID, restoredID)
	actor.ScopeID = uuid.New()
	_, err = lifecycleClient.ProductionState(ctx, backend.DB, actor, videoDoc)
	require.Error(t, err)
	login, err := auth.Login(ctx, email, password, false)
	require.NoError(t, err)
	require.NotEmpty(t, login.AccessToken)
	lifecycleServer.Stop()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, backendServer.URL+"/api/project-creations/"+creationRequest.String(), nil)
	require.NoError(t, err)
	request.Header.Set("X-Creation-Scope", scope.String())
	identityhttp.SetSocketAccessCredentials(request, false, login.AccessToken, login.CSRFToken)
	response, err := backendServer.Client().Do(request)
	require.NoError(t, err)
	defer func() { assert.NoError(t, response.Body.Close()) }()
	require.Equal(t, http.StatusServiceUnavailable, response.StatusCode)
}

func seedProductCanvasInvitation(t *testing.T, backend *gorm.DB, canvas *pgcanvas.ServiceLifecycle, owner uuid.UUID) (uuid.UUID, uuid.UUID) {
	t.Helper()
	var org uuid.UUID
	require.NoError(t, backend.Raw(`SELECT org_id FROM identity."user" WHERE id=?`, owner).Row().Scan(&org))
	team := uuid.New()
	input := canvasapp.ProjectRegistration{OperationID: uuid.New(), ProjectID: uuid.New(), CanvasID: uuid.New(), OrgID: org, ScopeID: uuid.New(), Name: "浏览器验收团队画布"}
	require.NoError(t, backend.WithContext(t.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`INSERT INTO workspace.team(id,name,created_by) VALUES(?,'浏览器验收团队',?)`, team, owner).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'team_admin','active',now(),'created')`, team, owner).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)`, input.ScopeID, team, org).Error; err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,initial_canvas_id,independent_canvas,name,aspect_ratio,style_type)
VALUES(?,?,?,?,?,true,?,'16:9','realistic')`, input.ProjectID, org, owner, input.ScopeID, input.CanvasID, input.Name).Error
	}))
	state, err := canvas.RegisterProject(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, canvasapp.ProjectRegistered, state)
	var legacyExists bool
	require.NoError(t, backend.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.document WHERE id=?)`, input.CanvasID).Row().Scan(&legacyExists))
	require.False(t, legacyExists)
	return team, input.CanvasID
}
