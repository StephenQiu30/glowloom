package http

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestAdminGovernanceProxyAuthorizationAndForwarding(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const token = "governance-service-token-at-least-32-chars"
	var gotAuth, gotActor, gotPath, gotQuery string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotActor = r.Header.Get("X-Glowloom-Admin-Actor")
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	defer upstream.Close()

	adminID := uuid.New()
	setupRouter := func(role string) *gin.Engine {
		r := gin.New()
		api := r.Group("/api", func(c *gin.Context) {
			c.Set("principal", identity.Principal{
				ID:           adminID,
				OrgID:        uuid.New(),
				PlatformRole: role,
			})
		})
		RegisterAdminGovernance(api, upstream.URL, token)
		return r
	}

	// Non-admin must receive 403.
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/knowledge/projects", nil)
	setupRouter("creator").ServeHTTP(w, req)
	require.Equal(t, http.StatusForbidden, w.Code)

	// Path traversal must receive 400.
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/knowledge/..%2Fsecret", nil)
	setupRouter("platform_admin").ServeHTTP(w, req)
	require.Equal(t, http.StatusBadRequest, w.Code)

	// Authorized platform_admin forwards cleanly with service token & actor header.
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/knowledge/audits?status=warned", nil)
	setupRouter("platform_admin").ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "Bearer "+token, gotAuth)
	require.Equal(t, adminID.String(), gotActor)
	require.Equal(t, "/internal/admin/governance/knowledge/audits", gotPath)
	require.Equal(t, "status=warned", gotQuery)
	require.True(t, strings.Contains(w.Body.String(), `"items":[]`))
}

func TestNormalizeAgentHTTPOrigin(t *testing.T) {
	require.Equal(t, "http://agent:4401", normalizeAgentHTTPOrigin("grpc://agent:4402"))
	require.Equal(t, "https://agent.internal:4401", normalizeAgentHTTPOrigin("grpcs://agent.internal:4402/"))
	require.Equal(t, "http://127.0.0.1:4401", normalizeAgentHTTPOrigin("http://127.0.0.1:4401/"))
}
