package app

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestCanvasGatewayProxyForwardsHeadersAndBody(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var seenPath, seenOrigin, seenCookie, seenCSRF, seenScope, seenHost string
	canvasUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.RequestURI()
		seenOrigin = r.Header.Get("Origin")
		seenCookie = r.Header.Get("Cookie")
		seenCSRF = r.Header.Get("X-CSRF-Token")
		seenScope = r.Header.Get("X-Creation-Scope")
		seenHost = r.Host
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"doc-1","ok":true}`))
	}))
	defer canvasUpstream.Close()

	router := gin.New()
	api := router.Group("/api")
	if err := registerCanvasGatewayProxy(api, canvasUpstream.URL); err != nil {
		t.Fatalf("register proxy: %v", err)
	}

	gateway := httptest.NewServer(router)
	defer gateway.Close()

	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, gateway.URL+"/api/canvases/11111111-1111-4111-8111-111111111111?view=full", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "localhost:1122"
	req.Header.Set("Origin", "http://localhost:1122")
	req.Header.Set("Cookie", "glowloom_access=token-123")
	req.Header.Set("X-CSRF-Token", "csrf-proof")
	req.Header.Set("X-Creation-Scope", "22222222-2222-4222-8222-222222222222")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}

	if resp.StatusCode != http.StatusOK || string(body) != `{"id":"doc-1","ok":true}` {
		t.Fatalf("unexpected response: %d %s", resp.StatusCode, string(body))
	}
	if seenPath != "/api/canvases/11111111-1111-4111-8111-111111111111?view=full" {
		t.Fatalf("unexpected path: %q", seenPath)
	}
	if seenHost != "localhost:1122" || seenOrigin != "http://localhost:1122" || seenCookie != "glowloom_access=token-123" || seenCSRF != "csrf-proof" || seenScope != "22222222-2222-4222-8222-222222222222" {
		t.Fatalf("headers not preserved: host=%q origin=%q cookie=%q csrf=%q scope=%q", seenHost, seenOrigin, seenCookie, seenCSRF, seenScope)
	}
}
