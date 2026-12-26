package http_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type memoryAccessStub struct{ err error }

func (s memoryAccessStub) AuthorizeProject(context.Context, identity.Principal, uuid.UUID, bool) error {
	return s.err
}

type memoryRuntimeStub struct {
	lastOp     string
	lastParams map[string]string
	lastBody   any
}

func (r *memoryRuntimeStub) Request(_ context.Context, op string, params map[string]string, _ url.Values, body any, _ string) (*stdhttp.Response, error) {
	r.lastOp = op
	r.lastParams = params
	r.lastBody = body
	payload := `{"actor_preferences":[],"project_preferences":[]}`
	switch op {
	case "updateAgentSession":
		return &stdhttp.Response{StatusCode: 409, Body: io.NopCloser(bytes.NewBufferString(`{"error":"run_already_active","message":"private detail"}`))}, nil
	case "upsertAgentMemoryPreference":
		payload = `{"preference":{"id":"11111111-1111-4111-8111-111111111111","scope":"project","pref_key":"输出风格","pref_value":"简洁"}}`
	case "deleteAgentMemoryPreference":
		payload = `{"deleted":true,"id":"` + params["prefId"] + `"}`
	}
	return &stdhttp.Response{
		StatusCode: stdhttp.StatusOK,
		Header:     stdhttp.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(bytes.NewBufferString(payload)),
	}, nil
}

func TestAgentMemoryPreferencesHTTPHandlers(t *testing.T) {
	gin.SetMode(gin.TestMode)
	pid := uuid.New()
	prefID := uuid.New()
	principal := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}

	rt := &memoryRuntimeStub{}
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("principal", principal)
		c.Next()
	})
	agenthttp.
		NewPublicHandler(nil, memoryAccessStub{}, rt).Register(router.Group("/api"))

	// 1. GET list
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/api/projects/"+pid.String()+"/agent/memory/preferences", nil)
	router.ServeHTTP(w, req)
	if w.Code != stdhttp.StatusOK || rt.lastOp != "listAgentMemoryPreferences" {
		t.Fatalf("GET preferences failed: code=%d op=%s body=%s", w.Code, rt.lastOp, w.Body.String())
	}

	// 2. PUT upsert valid
	bodyBytes, _ := json.Marshal(map[string]string{
		"scope":      "project",
		"pref_key":   "输出风格",
		"pref_value": "简洁",
	})
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPut, "/api/projects/"+pid.String()+"/agent/memory/preferences", bytes.NewReader(bodyBytes))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)
	if w.Code != stdhttp.StatusOK || rt.lastOp != "upsertAgentMemoryPreference" {
		t.Fatalf("PUT preference failed: code=%d op=%s body=%s", w.Code, rt.lastOp, w.Body.String())
	}
	sent, ok := rt.lastBody.(runtimeclient.UpsertMemoryPreferenceRequest)
	if !ok || sent.Scope != "project" || sent.PrefKey != "输出风格" {
		t.Fatalf("unexpected forwarded upsert payload: %#v", rt.lastBody)
	}

	// 3. PUT invalid scope rejected with 400
	badBytes, _ := json.Marshal(map[string]string{
		"scope":      "global_invalid",
		"pref_key":   "k",
		"pref_value": "v",
	})
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPut, "/api/projects/"+pid.String()+"/agent/memory/preferences", bytes.NewReader(badBytes))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)
	if w.Code != stdhttp.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for invalid scope, got %d", w.Code)
	}

	// 4. DELETE valid preference UUID
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), stdhttp.MethodDelete, "/api/projects/"+pid.String()+"/agent/memory/preferences/"+prefID.String(), nil)
	router.ServeHTTP(w, req)
	if w.Code != stdhttp.StatusOK || rt.lastOp != "deleteAgentMemoryPreference" || rt.lastParams["prefId"] != prefID.String() {
		t.Fatalf("DELETE preference failed: code=%d op=%s params=%v body=%s", w.Code, rt.lastOp, rt.lastParams, w.Body.String())
	}
}

type pendingConversation struct{ pid, sid uuid.UUID }

func (p pendingConversation) UnresolvedConversationRuns(_ context.Context, _ identity.Principal, pid, sid uuid.UUID) ([]uuid.UUID, error) {
	if pid == p.pid && sid == p.sid {
		return []uuid.UUID{uuid.New()}, nil
	}
	return nil, nil
}

func TestDeleteWaitsForConversationReconciliation(t *testing.T) {
	pending := pendingConversation{uuid.New(), uuid.New()}
	principal := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	rt := &memoryRuntimeStub{}
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", principal); c.Next() })
	agenthttp.NewPublicHandler(nil, memoryAccessStub{}, rt).WithConversationHistory(nil, pending).Register(router.Group("/api"))
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPatch, "/api/projects/"+pending.pid.String()+"/agent/sessions/"+pending.sid.String(), bytes.NewBufferString(`{"action":"delete"}`))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)
	if w.Code != stdhttp.StatusConflict || rt.lastOp != "" {
		t.Fatalf("delete sent while reconciliation pending: %d %s", w.Code, rt.lastOp)
	}
	require.Contains(t, w.Body.String(), `"code":"session_has_active_run"`)
}
func TestDeleteUsesSameProblemAfterConcurrentRunAdmission(t *testing.T) {
	principal := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", principal); c.Next() })
	agenthttp.NewPublicHandler(nil, memoryAccessStub{}, &memoryRuntimeStub{}).Register(router.Group("/api"))
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), "PATCH", "/api/projects/"+uuid.NewString()+"/agent/sessions/"+uuid.NewString(), bytes.NewBufferString(`{"action":"delete"}`))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(w, req)
	require.Equal(t, 409, w.Code)
	require.Contains(t, w.Body.String(), `"code":"session_has_active_run"`)
	require.NotContains(t, w.Body.String(), "private detail")
}

func TestConversationReceiptAndChronologyHTTP(t *testing.T) {
	principal := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	project, sid, operation := uuid.New(), uuid.New(), uuid.New()
	accepted := time.Date(2026, 12, 26, 11, 12, 13, 123456000, time.FixedZone("local", 8*3600))
	token := uuid.NewString()
	internal := httptest.NewServer(stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("X-Agent-Audience") != "agent" {
			t.Error("missing authenticated audience")
			w.WriteHeader(403)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/internal/agent/conversation-operations":
			var body runtimeclient.AttachOperationRequest
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if r.Method != "POST" || body.ActorID != principal.ID.String() || body.OrgID != principal.OrgID.String() || body.ScopeID != principal.ScopeID.String() || body.ProjectID != project.String() || body.SessionID != sid.String() || body.OperationID != operation.String() || body.Title != "纸风车" || body.CreationType != "video" || !body.AcceptedAt.Equal(accepted) {
				t.Errorf("invalid verified receipt: %#v", body)
			}
			_ = json.NewEncoder(w).Encode(runtimeclient.SessionView{Id: sid.String(), ActorId: body.ActorID, OrgId: body.OrgID, ScopeId: body.ScopeID, ProjectId: body.ProjectID, Title: body.Title})
		case "/internal/agent/sessions/" + sid.String() + "/runs":
			query := r.URL.Query()
			if query.Get("include_operations") != "true" || query.Get("actor_id") != principal.ID.String() || query.Get("project_id") != project.String() || query.Get("scope_id") != principal.ScopeID.String() || query.Get("org_id") != principal.OrgID.String() || query.Get("limit") != "1" {
				t.Errorf("missing scoped timeline query: %v", query)
			}
			_ = json.NewEncoder(w).Encode(agenthttp.RunPage{Items: []runtimeclient.RunSummary{}, Timeline: []agenthttp.ConversationEntry{{ID: operation, Kind: "video", CreatedAt: accepted.Format(time.RFC3339Nano)}}})
		default:
			t.Errorf("unexpected call %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer internal.Close()
	rt, err := runtimeclient.New(internal.URL, token)
	require.NoError(t, err)
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", principal); c.Next() })
	agenthttp.NewPublicHandler(nil, memoryAccessStub{}, rt).
		WithConversationOperation(func(_ context.Context, s domain.Scope, id uuid.UUID) (app.ConversationOperation, error) {
			if id != operation || s.ProjectID != project || s.ScopeID != principal.ScopeID || s.ActorID != principal.ID {
				return app.ConversationOperation{}, domain.ErrNotFound
			}
			return app.ConversationOperation{CreationType: "video", Title: "纸风车", AcceptedAt: accepted}, nil
		}).
		WithRunEvidence(func(context.Context, domain.Scope, uuid.UUID, uuid.UUID) (bool, error) { return false, nil }).
		Register(router.Group("/api"))
	request := func(method, path string, body any) *httptest.ResponseRecorder {
		payload, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), method, "/api/projects/"+project.String()+"/agent/"+path, bytes.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		return response
	}
	post := func(id uuid.UUID) *httptest.ResponseRecorder {
		return request("POST", "conversation-operations", map[string]uuid.UUID{"operation_id": id, "session_id": sid})
	}
	require.Equal(t, 404, post(uuid.New()).Code)
	result := post(operation)
	require.Equal(t, 200, result.Code, result.Body.String())
	response := request("GET", "sessions/"+sid.String()+"/runs?include_operations=true&limit=1&actor_id="+uuid.NewString(), nil)
	require.Equal(t, 200, response.Code, response.Body.String())
	var page agenthttp.RunPage
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &page))
	require.NotNil(t, page.Items)
	require.Len(t, page.Timeline, 1)
	require.Equal(t, operation, page.Timeline[0].ID)
}

func TestConversationArchiveRequiresEveryOwnedTaskToSettle(t *testing.T) {
	principal := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	project, sid := uuid.New(), uuid.New()
	first := uuid.MustParse("11111111-1111-4111-8111-111111111111")
	last := uuid.MustParse("22222222-2222-4222-8222-222222222222")
	token := uuid.NewString()
	archived := make(chan int, 2)
	internal := httptest.NewServer(stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("X-Agent-Audience") != "agent" {
			t.Error("unauthenticated")
			w.WriteHeader(403)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/internal/agent/sessions/" + sid.String() + "/operation-ids":
			q := r.URL.Query()
			if r.Method != "GET" || q.Get("actor_id") != principal.ID.String() || q.Get("scope_id") != principal.ScopeID.String() || q.Get("project_id") != project.String() {
				t.Error("invalid scope")
			}
			if q.Get("cursor") == "" {
				_ = json.NewEncoder(w).Encode(gin.H{"items": []uuid.UUID{first}, "next_cursor": first.String()})
				return
			}
			if q.Get("cursor") != first.String() {
				t.Error("cursor not preserved")
			}
			_ = json.NewEncoder(w).Encode(gin.H{"items": []uuid.UUID{last}})
		case "/internal/agent/sessions/" + sid.String():
			var body runtimeclient.VerifiedArchiveRequest
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || r.Method != "PATCH" || body.Action != "delete" || body.ActorId != principal.ID.String() {
				t.Errorf("invalid archive: %#v", body)
			}
			archived <- body.VerifiedOperationCount
			_ = json.NewEncoder(w).Encode(runtimeclient.SessionView{Id: sid.String(), ActorId: principal.ID.String(), OrgId: principal.OrgID.String(), ScopeId: principal.ScopeID.String(), ProjectId: project.String()})
		default:
			t.Errorf("unexpected request %s", r.URL)
			w.WriteHeader(404)
		}
	}))
	defer internal.Close()
	client, err := runtimeclient.New(internal.URL, token)
	require.NoError(t, err)
	settled := false
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", principal); c.Next() })
	agenthttp.NewPublicHandler(nil, memoryAccessStub{}, client).WithConversationSettlement(func(_ context.Context, s domain.Scope, ids []uuid.UUID) (bool, error) {
		require.Equal(t, principal.ID, s.ActorID)
		require.Len(t, ids, 1)
		return ids[0] == first || settled, nil
	}).Register(router.Group("/api"))
	archive := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), "PATCH", "/api/projects/"+project.String()+"/agent/sessions/"+sid.String()+"?verified_operation_count=999", bytes.NewBufferString(`{"action":"delete"}`))
		req.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(w, req)
		return w
	}
	blocked := archive()
	require.Equal(t, 409, blocked.Code, blocked.Body.String())
	require.Contains(t, blocked.Body.String(), `"code":"session_has_active_run"`)
	require.Empty(t, archived)
	settled = true
	allowed := archive()
	require.Equal(t, 200, allowed.Code, allowed.Body.String())
	require.Len(t, archived, 1)
	require.Equal(t, 2, <-archived)
}
