package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type conversationStore struct {
	app.BusinessStore
	authority domain.Authority
}

func (s *conversationStore) ReadAuthority(context.Context, identity.Principal, uuid.UUID, uuid.UUID) (domain.Authority, error) {
	return s.authority, nil
}

func TestConversationControlStatusDoesNotRequireAgentAvailability(t *testing.T) {
	gin.SetMode(gin.TestMode)
	s := &conversationStore{authority: domain.Authority{Admission: domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), Scope: domain.Scope{ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), ProjectID: uuid.New()}}}}
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", app.Principal(s.authority.Scope)) })
	NewPublicHandler(s, nil, nil).Register(router.Group("/api"))
	path := "/api/projects/" + s.authority.Scope.ProjectID.String() + "/agent/sessions/" + s.authority.SessionID.String() + "/runs/" + s.authority.RootRunID.String() + "/commands/current"
	out := httptest.NewRecorder()
	router.ServeHTTP(out, httptest.NewRequestWithContext(t.Context(), "GET", path, nil))
	if out.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("private control response must not be cached")
	}
	if out.Code != 200 {
		t.Fatalf("Go control facts must remain readable without Agent: status %d body %s", out.Code, out.Body.String())
	}
}

type conversationSourceFixture struct {
	called bool
	actor  uuid.UUID
}

func (f *conversationSourceFixture) CheckConversationSources(_ context.Context, a identity.Principal, _ uuid.UUID, _ prompt.Draft) error {
	f.called = true
	if a.ID != f.actor {
		return identity.ErrForbidden
	}
	return prompt.ErrReferenceUnavailable
}
func (s *conversationStore) ValidateGrant(context.Context, domain.Grant) (domain.Grant, error) {
	return domain.Grant{Scope: s.authority.Scope}, nil
}
func TestConversationModelSourceCheckUsesCurrentGrantAuthority(t *testing.T) {
	gin.SetMode(gin.TestMode)
	s := &conversationStore{authority: domain.Authority{Admission: domain.Admission{Scope: domain.Scope{ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), ProjectID: uuid.New()}}}}
	source := &conversationSourceFixture{actor: s.authority.Scope.ActorID}
	router := gin.New()
	token := strings.Repeat("a", 48)
	NewBusinessHandler(s, app.Capabilities{}, token).WithInputSources(source).Register(router)
	raw := `{"grant":{},"draft":{"schemaVersion":1,"document":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"test"}]}]},"references":[],"modelVersion":null,"mode":null,"params":{},"labelState":{"highWater":{"image":0,"video":0,"audio":0,"subject":0},"allocations":{}}}}`
	request := httptest.NewRequestWithContext(t.Context(), "POST", "/internal/agent-business/input-sources/validate", strings.NewReader(raw))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("X-Agent-Audience", "agent-business")
	out := httptest.NewRecorder()
	router.ServeHTTP(out, request)
	if out.Code != 422 || !source.called || !strings.Contains(out.Body.String(), "conversation_reference_unavailable") {
		t.Fatalf("revoked source allowed at model boundary: %d %s", out.Code, out.Body.String())
	}
}

type historyProjectAccess func(context.Context, identity.Principal, uuid.UUID, bool) error

func (f historyProjectAccess) AuthorizeProject(ctx context.Context, principal identity.Principal, project uuid.UUID, write bool) error {
	return f(ctx, principal, project, write)
}

type historyRuntime func(context.Context, string, map[string]string, url.Values, any, string) (*stdhttp.Response, error)

func (f historyRuntime) Request(ctx context.Context, op string, params map[string]string, query url.Values, body any, cursor string) (*stdhttp.Response, error) {
	return f(ctx, op, params, query, body, cursor)
}

func TestConversationHistoryUpdateRequiresProjectWriteAndVerifiesReceipt(t *testing.T) {
	gin.SetMode(gin.TestMode)
	scope := domain.Scope{ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), ProjectID: uuid.New()}
	sid := uuid.NewString()
	writable := false
	mismatch := false
	calls := 0
	access := historyProjectAccess(func(_ context.Context, actor identity.Principal, project uuid.UUID, write bool) error {
		if actor.ID != scope.ActorID || project != scope.ProjectID || !write {
			t.Fatalf("incorrect project write authorization: %v %v %v", actor.ID, project, write)
		}
		if !writable {
			return identity.ErrForbidden
		}
		return nil
	})
	runtime := historyRuntime(func(_ context.Context, op string, params map[string]string, _ url.Values, body any, _ string) (*stdhttp.Response, error) {
		calls++
		input := body.(runtimeclient.UpdateSessionRequest)
		if op != "updateAgentSession" || params["sid"] != sid ||
			input.Action != "rename" || input.Title == nil || *input.Title != "新标题" ||
			input.ActorId != scope.ActorID.String() || input.ProjectId != scope.ProjectID.String() ||
			input.OrgId != scope.OrgID.String() || input.ScopeId != scope.ScopeID.String() {
			t.Fatalf("incorrect trusted mutation: %s %v %+v", op, params, input)
		}
		id := sid
		if mismatch {
			id = uuid.NewString()
		}
		reply := `{"id":"` + id + `","actor_id":"` + input.ActorId + `","org_id":"` + input.OrgId + `","scope_id":"` + input.ScopeId + `","project_id":"` + input.ProjectId + `","title":"新标题","pinned":true}`
		return &stdhttp.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(reply))}, nil
	})
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", app.Principal(scope)) })
	NewPublicHandler(nil, access, runtime).Register(router.Group("/api"))
	path := "/api/projects/" + scope.ProjectID.String() + "/agent/sessions/" + strings.ToUpper(sid)
	send := func(body string) *httptest.ResponseRecorder {
		request := httptest.NewRequestWithContext(t.Context(), "PATCH", path, strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		out := httptest.NewRecorder()
		router.ServeHTTP(out, request)
		return out
	}
	rename := `{"action":"rename","title":" 新标题 "}`
	if out := send(rename); out.Code != 403 || calls != 0 {
		t.Fatalf("read-only actor can mutate history: %d %s", out.Code, out.Body)
	}
	writable = true
	if out := send(`{"action":"delete","title":"同时改名"}`); out.Code != 422 || calls != 0 {
		t.Fatalf("mixed mutation accepted: %d %s", out.Code, out.Body)
	}
	if out := send(rename); out.Code != 200 || calls != 1 || !strings.Contains(out.Body.String(), "新标题") {
		t.Fatalf("rename receipt not returned: %d %s", out.Code, out.Body)
	}
	mismatch = true
	if out := send(rename); out.Code != 404 || calls != 2 {
		t.Fatalf("unexpected session receipt exposed: %d %s", out.Code, out.Body)
	}
}

func TestPauseChecksWorkflowOwnershipWithinTeamScope(t *testing.T) {
	a := domain.Authority{Admission: domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), Scope: domain.Scope{ProjectID: uuid.New(), ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}}}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/", nil)
	for _, id := range []string{"temporal:" + a.RootRunID.String(), "legacy-workflow", ""} {
		h := PublicHandler{runtime: historyRuntime(func(_ context.Context, op string, params map[string]string, query url.Values, _ any, _ string) (*stdhttp.Response, error) {
			if op != "getAgentRun" || params["rid"] != a.RootRunID.String() || query.Get("org_id") != a.Scope.OrgID.String() || query.Get("scope_id") != a.Scope.ScopeID.String() {
				t.Fatalf("unexpected runtime route or team scope: %s %v %v", op, params, query)
			}
			body := fmt.Sprintf(`{"root_run_id":%q,"state":{"workflow_run_id":%q}}`, a.RootRunID.String(), id)
			return &stdhttp.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		err := h.checkPauseSupport(ctx, a)
		if id == "temporal:"+a.RootRunID.String() && !errors.Is(err, domain.ErrBlocked) || !strings.HasPrefix(id, "temporal:") && err != nil {
			t.Fatalf("owner %q: %v", id, err)
		}
	}
}

func TestRetryChecksOriginalBeforeNewAdmission(t *testing.T) {
	scope := domain.Scope{ProjectID: uuid.New(), ActorID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	sid, rid, original := uuid.New(), uuid.New(), uuid.New()
	for _, tc := range []struct {
		name, status                                  string
		approval, unknown, projected, foreign, replay bool
		want                                          error
	}{
		{name: "ordinary completed", status: "completed"},
		{name: "approved paid order", status: "completed", approval: true, want: domain.ErrBlocked},
		{name: "payment queued", status: "queued", approval: true, want: domain.ErrBlocked},
		{name: "approval waiting", status: "waiting_approval", approval: true, want: domain.ErrBlocked},
		{name: "payment running", status: "running", approval: true, want: domain.ErrBlocked},
		{name: "failed before any submission", status: "failed", approval: true},
		{name: "cancelled before submission", status: "cancelled", approval: true},
		{name: "uncertain payment", status: "failed", approval: true, unknown: true, want: domain.ErrBlocked},
		{name: "legacy uncertain outcome", status: "failed", projected: true, want: domain.ErrBlocked},
		{name: "foreign original", status: "failed", foreign: true, want: domain.ErrNotFound},
		{name: "replay accepted before an ownership transition", replay: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reads := 0
			h := PublicHandler{runtime: historyRuntime(func(_ context.Context, op string, params map[string]string, query url.Values, _ any, _ string) (*stdhttp.Response, error) {
				reads++
				if op != "getAgentRun" || query.Get("scope_id") != scope.ScopeID.String() || query.Get("project_id") != scope.ProjectID.String() {
					t.Fatalf("unexpected runtime read %s %v", op, query)
				}
				id, session := original, sid
				if reads == 1 {
					if params["rid"] != rid.String() {
						t.Fatalf("replay check used %s", params["rid"])
					}
					if !tc.replay {
						return &stdhttp.Response{StatusCode: 404, Body: io.NopCloser(strings.NewReader("{}"))}, nil
					}
					id = rid
				} else if params["rid"] != original.String() {
					t.Fatal("unexpected original run")
				}
				state := map[string]any{"status": tc.status}
				if tc.approval {
					state["workflow_run_id"] = "temporal:" + original.String()
				}
				if tc.unknown {
					state["error_code"] = "execution_outcome_unknown"
				}
				if tc.projected {
					state["failure"] = map[string]string{"code": "execution_outcome_unknown"}
				}
				if tc.foreign {
					session = uuid.New()
				}
				body, err := json.Marshal(map[string]any{"root_run_id": id, "session_id": session, "state": state})
				if err != nil {
					t.Fatal(err)
				}
				return &stdhttp.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
			})}
			if err := h.checkRetrySupport(t.Context(), scope, sid, rid, original); !errors.Is(err, tc.want) {
				t.Fatalf("got %v want %v", err, tc.want)
			}
			if tc.replay && reads != 1 {
				t.Fatalf("existing request read the original %d times", reads-1)
			}
		})
	}
}

func TestExplicitTurnModeValidation(t *testing.T) {
	for _, valid := range []string{
		"direct-text", "draft", "estimate", "status", "pause",
		"canvas-draft", "canvas-patch", "media-only", "unrestricted",
	} {
		if !isValidExplicitTurnMode(valid) {
			t.Fatalf("expected %q to be valid explicit turn_mode", valid)
		}
	}
	for _, invalid := range []string{"", "unknown", "DRAFT", "chat"} {
		if isValidExplicitTurnMode(invalid) {
			t.Fatalf("expected %q to be rejected as explicit turn_mode", invalid)
		}
	}
}
