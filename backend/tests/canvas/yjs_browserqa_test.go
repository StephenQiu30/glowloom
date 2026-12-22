//go:build browserqa

package canvas_test

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/tests/routerfixture"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

// TestYjsBrowserFixture runs only in an explicitly isolated QA process. Its login
// helper is not compiled into the application binary or ordinary test targets.
func TestYjsBrowserFixture(t *testing.T) {
	output := os.Getenv("GLOWLOOM_BROWSER_QA_OUTPUT")
	if output == "" {
		t.Fatal("explicit fixture output directory required")
	}
	database := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	origin := os.Getenv("GLOWLOOM_BROWSER_QA_ORIGIN")
	if origin == "" {
		origin = "http://[::1]:1126"
	}
	cfg := config.Config{Env: "local", HTTPAddr: "127.0.0.1:8080", PublicOrigin: origin, CanvasRuntimeURL: os.Getenv("GLOWLOOM_CANVAS_RUNTIME_URL"), CanvasRuntimeToken: os.Getenv("GLOWLOOM_COLLAB_RUNTIME_TOKEN")}
	if other := os.Getenv("GLOWLOOM_BROWSER_QA_PEER_ADDR"); other != "" {
		own := os.Getenv("GLOWLOOM_BROWSER_QA_ADDR")
		for _, addr := range []string{own, other} {
			host, port, err := net.SplitHostPort(addr)
			n, parseErr := strconv.ParseUint(port, 10, 16)
			if err != nil || host != "127.0.0.1" || parseErr != nil || n == 0 {
				t.Fatal("replica fixtures require explicit loopback listeners")
			}
		}
		id := func(addr string) string { return "qa-" + strings.TrimPrefix(addr, "127.0.0.1:") }
		cfg.IdentityKey = os.Getenv("GLOWLOOM_BROWSER_QA_PEER_KEY")
		if cfg.IdentityKey == "" {
			t.Fatal("replicas require a shared ephemeral QA key")
		}
		cfg.CanvasRoomID = id(own)
		cfg.CanvasRoomPeers = id(own) + "=http://" + own + "," + id(other) + "=http://" + other
	} else {
		cfg = identityfixture.Configure(t, cfg)
	}
	if cfg.CanvasRuntimeURL == "" || len(cfg.CanvasRuntimeToken) < 32 {
		t.Fatal("private QA runtime required")
	}
	invitationQA := os.Getenv("GLOWLOOM_BROWSER_QA_CANVAS_INVITE") == "true"
	accessQA := os.Getenv("GLOWLOOM_BROWSER_QA_TEAM_ACCESS") == "true"
	ownerPassword, recipientPassword := uuid.NewString()+"Aa!", uuid.NewString()+"Aa!"
	accounts := []identity.AuthResult{identityfixture.Create(t, database, cfg, "协作验收甲", ownerPassword), identityfixture.Create(t, database, cfg, "协作验收乙", recipientPassword)}
	if accessQA {
		// Use the same recent-authentication check as team settings without
		// giving the browser a password or adding another QA endpoint.
		auth, err := identityruntime.NewAuth(database, cfg, time.Now)
		if err != nil {
			t.Fatal(err)
		}
		if err := auth.Reauthenticate(t.Context(), accounts[0].Token, ownerPassword); err != nil {
			t.Fatal(err)
		}
	}
	team, scope, project := uuid.New(), uuid.New(), uuid.New()
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO workspace.team(id,name,created_by) VALUES(?,'Yjs 三页面验收',?)`, []any{team, accounts[0].User.ID}},
		{`INSERT INTO workspace.creation_scope(id,kind,team_id,physical_scope_id) VALUES(?,'team',?,?)`, []any{scope, team, accounts[0].User.OrgID}},
		{`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'team_admin','active',now(),'created'),(?,?,'member','active',now(),'invited')`, []any{team, accounts[0].User.ID, team, accounts[1].User.ID}},
		{`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type) VALUES(?,?,?,?,'多人协作验收','16:9','realistic')`, []any{project, accounts[0].User.OrgID, accounts[0].User.ID, scope}},
	} {
		if err := database.Exec(q.sql, q.args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	if invitationQA {
		if err := database.Exec(`DELETE FROM workspace.team_member WHERE team_id=? AND user_id=?`, team, accounts[1].User.ID).Error; err != nil {
			t.Fatal(err)
		}
	}
	actor := identity.Principal{ID: accounts[0].User.ID, OrgID: accounts[0].User.OrgID, SessionID: accounts[0].Session.ID, CredentialEpoch: accounts[0].User.SessionEpoch, PlatformEpoch: accounts[0].User.PlatformEpoch, PlatformRole: accounts[0].User.PlatformRole, ScopeID: scope}
	store := canvasStore(database)
	document, err := canvas.NewService(store).Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "多人协作验收"})
	if err != nil {
		t.Fatal(err)
	}
	text := resourceNode("text")
	text.Title = "同段富文本"
	text.Config.Text = ptr("共同编辑：中文与emoji 🌏")
	text.X = 140
	text.Y = 140
	text.Width = ptr(480.0)
	text.Height = ptr(280.0)
	sourceA, sourceB := resourceNode("text"), resourceNode("text")
	sourceA.Title = "参考甲"
	sourceA.Config.Text = ptr("甲参考内容")
	sourceA.X = 720
	sourceA.Y = 100
	sourceA.Width = ptr(240.0)
	sourceA.Height = ptr(150.0)
	sourceB.Title = "参考乙"
	sourceB.Config.Text = ptr("乙参考内容")
	sourceB.X = 720
	sourceB.Y = 380
	sourceB.Width = ptr(240.0)
	sourceB.Height = ptr(150.0)
	// Only the isolated, explicitly requested load case seeds offscreen cards.
	// Drive the same graph validation as the three visible reference cards.
	nodeCount := 3
	if raw := os.Getenv("GLOWLOOM_BROWSER_QA_NODES"); raw != "" {
		nodeCount, err = strconv.Atoi(raw)
		if err != nil || nodeCount < 3 || nodeCount > domain.MaxNodes || os.Getenv("GLOWLOOM_BROWSER_QA_AGENT_DRAFTS") == "true" {
			t.Fatal("invalid browser QA node count or incompatible draft fixture")
		}
	}
	var retryDrafts func(context.Context) error
	if os.Getenv("GLOWLOOM_BROWSER_QA_AGENT_DRAFTS") == "true" {
		retryDrafts = browserAgentDrafts(t, yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken), actor, project, document.ID)
	} else {
		seeder := canvasfixture.NewLegacySeeder(database, store)
		_, err = seeder.Submit(t.Context(), actor, document.ID, uuid.NewString(), canvasfixture.EditInput{ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: 1, Operations: []domain.Operation{{Type: "create_node", Node: &text}, {Type: "create_node", Node: &sourceA}, {Type: "create_node", Node: &sourceB}}})
		if err != nil {
			t.Fatal(err)
		}
		for start := 3; start < nodeCount; start += 100 {
			batch := make([]domain.Node, 0, 100)
			for j := start; j < min(start+100, nodeCount); j++ {
				node := resourceNode("text")
				node.Title = "测试场景 " + strconv.Itoa(j)
				node.X, node.Y = 1750+float64(j%50)*460, 100+float64(j/50)*340
				node.Width, node.Height = ptr(350.0), ptr(240.0)
				node.Config.Text = ptr("协作压测 " + strconv.Itoa(j) + " — " + uuid.NewString())
				batch = append(batch, node)
			}
			if _, err := seeder.Submit(t.Context(), actor, document.ID, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes(batch)}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := database.Exec(`UPDATE workspace.project SET initial_canvas_id=? WHERE id=?`, document.ID, project).Error; err != nil {
		t.Fatal(err)
	}
	life, cancel := context.WithCancel(t.Context())
	defer cancel()
	storage := canvasRouterStorage(t, &cfg)
	if os.Getenv("GLOWLOOM_BROWSER_QA_MEDIA") == "true" {
		explicitConfig, loadErr := config.Load()
		if loadErr != nil || explicitConfig.ObjectStorage == nil {
			t.Fatal("isolated QA object storage configuration unavailable", loadErr)
		}
		storage, err = objectstorage.OpenProfiles(*explicitConfig.ObjectStorage)
		if err != nil {
			t.Fatal("isolated QA object storage registry unavailable")
		}
		t.Cleanup(storage.Close)
		cfg.ObjectStorage = explicitConfig.ObjectStorage
		if err := storage.PingProfile(t.Context(), cfg.ObjectStorage.DefaultWriteProfile); err != nil {
			t.Fatal("isolated QA object storage unavailable")
		}
	}
	router, err := routerfixture.NewBusinessRouter(zap.NewNop(), nil, noop.NewTracerProvider(), cfg, database, storage, identityruntime.SessionDependencies{}, life)
	if err != nil {
		t.Fatal(err)
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if retryDrafts != nil && r.Method == http.MethodPost && r.URL.Path == "/api/__qa/agent-drafts/retry" {
			if err := retryDrafts(r.Context()); err != nil {
				http.Error(w, err.Error(), http.StatusConflict)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/__qa/login/") {
			index := 0
			if strings.HasSuffix(r.URL.Path, "/b") {
				index = 1
			}
			http.SetCookie(w, &http.Cookie{Name: "glowloom_session", Value: accounts[index].Token, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
			http.SetCookie(w, &http.Cookie{Name: "glowloom_qa_csrf", Value: accounts[index].CSRFToken, Path: "/", SameSite: http.SameSiteLaxMode})
			http.Redirect(w, r, origin+"/projects", http.StatusSeeOther)
			return
		}
		router.ServeHTTP(w, r)
	})
	address := os.Getenv("GLOWLOOM_BROWSER_QA_ADDR")
	if address == "" {
		address = "127.0.0.1:1125"
	}
	if retryDrafts != nil || accessQA {
		host, _, splitErr := net.SplitHostPort(address)
		if splitErr != nil || !net.ParseIP(host).IsLoopback() {
			t.Fatal("privileged browser fixture requires a loopback listener")
		}
	}
	listener, err := (&net.ListenConfig{}).Listen(life, "tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(handler)
	_ = server.Listener.Close()
	server.Listener = listener
	server.Start()
	defer server.Close()
	manifest, _ := json.MarshalIndent(map[string]any{
		"canvasID": document.ID, "projectID": project, "scopeID": scope, "teamID": team,
		"nodeID": text.ID, "nodeCount": nodeCount, "teamAccess": accessQA,
		"actors": []uuid.UUID{accounts[0].User.ID, accounts[1].User.ID},
		"url":    origin + "/canvas?project_id=" + project.String() + "&canvas_id=" + document.ID.String(),
	}, "", "  ")
	if err := os.WriteFile(filepath.Join(output, "browser-fixture.json"), manifest, 0600); err != nil {
		t.Fatal(err)
	}
	if invitationQA {
		recipient, _ := json.Marshal(map[string]string{"email": accounts[1].User.Email, "password": recipientPassword})
		recipientPath := filepath.Join(output, "canvas-invite-recipient.json")
		if err := os.WriteFile(recipientPath, recipient, 0600); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Remove(recipientPath) })
	}
	timer := time.NewTimer(45 * time.Minute)
	defer timer.Stop()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-t.Context().Done():
			return
		case <-timer.C:
			return
		case <-ticker.C:
			if _, err := os.Stat(filepath.Join(output, "stop-browser-fixture")); err == nil {
				return
			}
		}
	}
}
