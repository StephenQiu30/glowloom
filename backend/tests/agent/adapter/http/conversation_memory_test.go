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

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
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
