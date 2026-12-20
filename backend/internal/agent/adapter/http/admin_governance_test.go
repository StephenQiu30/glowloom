package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type captureAuthority func(context.Context, identity.Principal, uuid.UUID, uuid.UUID) (domain.Authority, error)

func (f captureAuthority) ReadAuthority(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID) (domain.Authority, error) {
	return f(ctx, actor, pid, rid)
}
func (captureAuthority) ReviewRun(context.Context, identity.Principal, uuid.UUID, uuid.UUID) (app.RunReview, error) {
	return app.RunReview{}, domain.ErrUnavailable
}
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
		RegisterAdminGovernance(api, upstream.URL, token, nil)
		return r
	}

	// Non-admin must receive 403.
	w := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/memory/overview", nil)
	setupRouter("creator").ServeHTTP(w, req)
	require.Equal(t, http.StatusForbidden, w.Code)

	// Path traversal must receive 400.
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/memory/..%2Fsecret", nil)
	setupRouter("platform_admin").ServeHTTP(w, req)
	require.Equal(t, http.StatusBadRequest, w.Code)

	// Authorized platform_admin forwards cleanly with service token & actor header.
	w = httptest.NewRecorder()
	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/hitl/interrupts?status=pending", nil)
	setupRouter("platform_admin").ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "Bearer "+token, gotAuth)
	require.Equal(t, adminID.String(), gotActor)
	require.Equal(t, "/internal/admin/governance/hitl/interrupts", gotPath)
	require.Equal(t, "status=pending", gotQuery)
	require.True(t, strings.Contains(w.Body.String(), `"items":[]`))
}

func TestNormalizeAgentHTTPOrigin(t *testing.T) {
	require.Equal(t, "http://agent:4401", normalizeAgentHTTPOrigin("grpc://agent:4402"))
	require.Equal(t, "https://agent.internal:4401", normalizeAgentHTTPOrigin("grpcs://agent.internal:4402/"))
	require.Equal(t, "http://127.0.0.1:4401", normalizeAgentHTTPOrigin("http://127.0.0.1:4401/"))
}

func TestEvalCaptureRequiresOriginalRunAuthority(t *testing.T) {
	actor := identity.Principal{ID: uuid.New(), ScopeID: uuid.New(), OrgID: uuid.New(), PlatformRole: "platform_admin"}
	project, run := uuid.New(), uuid.New()
	forwarded := make(chan http.Header, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded <- r.Header.Clone()
		w.WriteHeader(http.StatusCreated)
	}))
	defer upstream.Close()
	router := gin.New()
	api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
	allowed := true
	RegisterAdminGovernance(api, upstream.URL, strings.Repeat("t", 32), captureAuthority(func(_ context.Context, principal identity.Principal, pid, rid uuid.UUID) (domain.Authority, error) {
		if !allowed || pid != project || rid != run || principal.ID != actor.ID {
			return domain.Authority{}, domain.ErrNotFound
		}
		return domain.Authority{Admission: domain.Admission{RootRunID: run, Scope: domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: pid}}}, nil
	}))
	send := func(pid, rid uuid.UUID) int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/platform/agent-governance/evals/capture-run/"+rid.String()+"?projectId="+pid.String(), nil)
		req.Header.Set("X-Glowloom-Eval-Project", uuid.NewString())
		req.Header.Set("X-Glowloom-Admin-Actor", uuid.NewString())
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}
	require.Equal(t, 404, send(uuid.New(), run))
	require.Equal(t, 404, send(project, uuid.New()))
	require.Equal(t, 201, send(project, run))
	require.Len(t, forwarded, 1)
	headers := <-forwarded
	require.Equal(t, actor.ID.String(), headers.Get("X-Glowloom-Admin-Actor"))
	require.Equal(t, project.String(), headers.Get("X-Glowloom-Eval-Project"))
	require.Equal(t, run.String(), headers.Get("X-Glowloom-Eval-Run"))
	require.Equal(t, actor.ScopeID.String(), headers.Get("X-Glowloom-Eval-Scope"))
	require.Equal(t, actor.OrgID.String(), headers.Get("X-Glowloom-Eval-Org"))
	allowed = false
	require.Equal(t, 404, send(project, run))
	require.Empty(t, forwarded)
}
