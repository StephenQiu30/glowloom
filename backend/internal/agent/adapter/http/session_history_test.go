package http

import (
	"context"
	"encoding/json"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestSpaceSessionHistory(t *testing.T) {
	gin.SetMode(gin.TestMode)
	actor := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), SessionID: uuid.New(), CredentialEpoch: 1}
	project, removed, home, canvas := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	build := func(pid uuid.UUID, name string) runtimeclient.SessionView {
		return runtimeclient.SessionView{Id: uuid.NewString(), ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), ProjectId: pid.String(), Title: name, Run: &runtimeclient.RunSnapshot{}}
	}
	private := build(removed, "revoked")
	first, second, third := build(project, "script"), build(home, "home"), build(canvas, "board")
	projectCanvas, homeCanvas, cid := uuid.NewString(), uuid.NewString(), uuid.NewString()
	first.CanvasId = &projectCanvas
	second.CanvasId = &homeCanvas
	third.CanvasId = &cid
	denied, corrupt, cycle := false, false, false
	calls, accessCalls := 0, 0
	runtime := historyRuntime(func(_ context.Context, op string, _ map[string]string, q url.Values, _ any, _ string) (*stdhttp.Response, error) {
		calls++
		if op != "listAgentHistory" || q.Get("actor_id") != actor.ID.String() || q.Get("org_id") != actor.OrgID.String() || q.Get("scope_id") != actor.ScopeID.String() || q.Has("project_id") {
			t.Fatalf("incorrect history scope %s %v", op, q)
		}
		var page runtimeclient.SessionPage
		switch q.Get("cursor") {
		case "":
			page = runtimeclient.SessionPage{Items: []runtimeclient.SessionView{private, first}, NextCursor: &first.Id}
		case first.Id:
			page = runtimeclient.SessionPage{Items: []runtimeclient.SessionView{second, third}}
		case second.Id:
			page = runtimeclient.SessionPage{Items: []runtimeclient.SessionView{third}}
		default:
			t.Fatal("unexpected cursor")
		}
		if corrupt {
			page.Items[0].ActorId = uuid.NewString()
		}
		if cycle && q.Get("cursor") != "" {
			page.NextCursor = &first.Id
		}
		data, _ := json.Marshal(page)
		return &stdhttp.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data)))}, nil
	})
	access := func(_ context.Context, a identity.Principal, ids []uuid.UUID) (map[uuid.UUID]app.HistoryProject, error) {
		if a.ID != actor.ID || a.SessionID != actor.SessionID || a.ScopeID != actor.ScopeID || len(ids) > 50 {
			t.Fatal("missing exact request authority or page bound")
		}
		accessCalls++
		if denied {
			return nil, identity.ErrForbidden
		}
		return map[uuid.UUID]app.HistoryProject{project: {}, home: {IndependentMedia: true, Writable: true}, canvas: {IndependentCanvas: true, Writable: true}}, nil
	}
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", actor) })
	NewPublicHandler(nil, nil, runtime).WithHistoryProjects(access).Register(router.Group("/api"))
	get := func(query string) *httptest.ResponseRecorder {
		out := httptest.NewRecorder()
		router.ServeHTTP(out, httptest.NewRequestWithContext(t.Context(), "GET", "/api/agent/history?"+query, nil))
		return out
	}
	for _, invalid := range []string{"cursor=bad", "limit=51", "limit=-1", "limit=2&limit=3", "project_id=" + project.String(), "actor_id=" + uuid.NewString(), "scope_id=" + uuid.NewString()} {
		if r := get(invalid); r.Code != 422 || calls != 0 {
			t.Fatalf("accepted %s: %d", invalid, r.Code)
		}
	}
	result := get("limit=2")
	var page AgentHistoryPage
	if result.Code != 200 || result.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(result.Body.Bytes(), &page) != nil || len(page.Items) != 2 || page.Items[0].ID != first.Id || page.Items[0].Writable || !page.Items[1].IndependentMedia || page.NextCursor != second.Id || strings.Contains(result.Body.String(), "revoked") || strings.Contains(result.Body.String(), `"run"`) || accessCalls != 2 {
		t.Fatalf("history scope, authorization, projection or cursor lost: %d %s", result.Code, result.Body)
	}
	if page.Items[0].CanvasID != "" || page.Items[1].CanvasID != homeCanvas {
		t.Fatal("project conversations must keep their project route and home canvas sessions must reopen their own canvas")
	}
	result = get("limit=2&cursor=" + page.NextCursor)
	page = AgentHistoryPage{}
	if result.Code != 200 || json.Unmarshal(result.Body.Bytes(), &page) != nil || len(page.Items) != 1 || page.Items[0].CanvasID != cid || !page.Items[0].Writable || page.NextCursor != "" {
		t.Fatalf("tail: %d %s", result.Code, result.Body)
	}
	second.CanvasId = nil
	page = AgentHistoryPage{}
	if r := get("limit=2"); r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &page) != nil || len(page.Items) != 2 || page.Items[1].ID != second.Id || page.Items[1].CanvasID != "" {
		t.Fatal("a home conversation without a canvas must keep its conversation route")
	}
	denied = true
	if r := get("limit=2"); r.Code != 403 || strings.Contains(r.Body.String(), "script") {
		t.Fatalf("revoked: %d %s", r.Code, r.Body)
	}
	denied, corrupt = false, true
	if r := get("limit=2"); r.Code != 503 || strings.Contains(r.Body.String(), "script") {
		t.Fatalf("identity mismatch: %d %s", r.Code, r.Body)
	}
	corrupt, cycle = false, true
	if r := get("limit=2"); r.Code != 503 {
		t.Fatalf("cursor cycle: %d", r.Code)
	}
}
