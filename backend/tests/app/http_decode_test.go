package app_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

func TestBoundedJSONAdaptsDecoderErrorsToPublicProblems(t *testing.T) {
	const limit = 64
	for _, tc := range []struct {
		name        string
		contentType string
		body        string
		status      int
		code        string
	}{
		{"valid", "application/json; charset=utf-8", `{"action":"pin"}`, http.StatusNoContent, ""},
		{"unknown field", "application/json", `{"action":"pin","unbound":true}`, http.StatusUnprocessableEntity, "invalid_request"},
		{"second value", "application/json", `{"action":"pin"} {}`, http.StatusUnprocessableEntity, "invalid_request"},
		{"overflow in value", "application/json", `{"action":"` + strings.Repeat("x", limit) + `"}`, http.StatusRequestEntityTooLarge, "request_too_large"},
		{"overflow after value", "application/json", `{"action":"pin"}` + strings.Repeat(" ", limit), http.StatusRequestEntityTooLarge, "request_too_large"},
		{"wrong type", "text/plain", `{"action":"pin"}`, http.StatusUnsupportedMediaType, "unsupported_media_type"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			router.PATCH("/session", func(c *gin.Context) {
				var input struct {
					Action string `json:"action"`
				}
				if httpapi.DecodeLimit(c, &input, limit) {
					c.Status(http.StatusNoContent)
				}
			})
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPatch, "/session", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", tc.contentType)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != tc.status {
				t.Fatalf("HTTP status = %d, want %d: %s", w.Code, tc.status, w.Body)
			}
			if tc.code != "" {
				var problem httpapi.Problem
				if err := json.Unmarshal(w.Body.Bytes(), &problem); err != nil {
					t.Fatalf("decode Problem: %v", err)
				}
				if problem.Code != tc.code || w.Header().Get("Content-Type") != "application/problem+json" {
					t.Fatalf("Problem = %+v, want code %q and problem+json content type", problem, tc.code)
				}
			}
		})
	}
}
