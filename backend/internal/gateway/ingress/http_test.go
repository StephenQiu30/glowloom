package ingress_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/ingress"
)

func TestAdminPresetsAndFetchModelsHTTP(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-demo-1234" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"id":"openai/gpt-4o"},{"id":"anthropic/claude-sonnet-4"}]}`))
	}))
	defer upstream.Close()

	fc := adapter.NewFencedClient(true)
	fc.OverrideTransport = upstream.Client().Transport
	svc := &ingress.Service{
		Discoverer: catalog.NewDiscoverer(fc),
		Embeddings: adapter.NewEmbeddingAdapter(fc),
		Media:      adapter.NewMediaAdapter(fc),
		AllowLocal: true,
	}
	handler := &ingress.HTTPHandler{
		Service:       svc,
		InternalToken: "test-internal-token-32-bytes-long-000",
	}
	r := gin.New()
	api := r.Group("/api")
	handler.RegisterPublic(api)
	handler.RegisterAdmin(api)

	// 1. GET /api/ai/admin/presets returns BeefTV-aligned provider presets including compatible custom relay.
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/ai/admin/presets", nil)
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"compatible"`) || !strings.Contains(rec.Body.String(), `"openrouter"`) {
		t.Fatalf("unexpected presets response: %d %s", rec.Code, rec.Body.String())
	}

	// 2. POST /api/ai/admin/channels/fetch-models discovers live models from custom OpenAI-compatible URL.
	body, _ := json.Marshal(map[string]any{
		"preset_id":             "compatible",
		"api_format":            "openai",
		"base_url":              upstream.URL + "/v1",
		"api_key":               "sk-demo-1234",
		"allow_private_network": true,
	})
	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/admin/channels/fetch-models", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK || !strings.Contains(rec2.Body.String(), `"anthropic/claude-sonnet-4"`) {
		t.Fatalf("unexpected fetch-models response: %d %s", rec2.Code, rec2.Body.String())
	}

	// 3. Unversioned inference endpoint (/api/ai/embeddings) is registered and rejects anonymous callers with 401.
	rec3 := httptest.NewRecorder()
	r.ServeHTTP(rec3, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/ai/embeddings", nil))
	if rec3.Code != http.StatusUnauthorized || !strings.Contains(rec3.Body.String(), `"integration_grant_invalid"`) {
		t.Fatalf("expected 401 integration_grant_invalid on /api/ai/embeddings, got %d %s", rec3.Code, rec3.Body.String())
	}

	// 4. Versioned legacy path (/api/ai/v1/models) must not exist (404).
	rec4 := httptest.NewRecorder()
	r.ServeHTTP(rec4, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/ai/v1/models", nil))
	if rec4.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on versioned /api/ai/v1/models, got %d %s", rec4.Code, rec4.Body.String())
	}
}
