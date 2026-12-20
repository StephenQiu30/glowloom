package http_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type listPrivateSkills struct {
	agenthttp.SkillStore
}

func (listPrivateSkills) ListSkills(context.Context, identity.Principal, uuid.UUID) ([]domain.SkillVersion, error) {
	return []domain.SkillVersion{{Name: "installed"}}, nil
}

func TestListSkillsReportsBuiltinCatalogFailure(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	agenthttp.
		RegisterSkillManagement(r.Group(""), listPrivateSkills{}, func(context.Context, uuid.UUID) ([]domain.SkillVersion, error) {
			return nil, domain.ErrUnavailable
		})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/projects/"+uuid.NewString()+"/agent/skills", nil))
	require.Equal(t, 503, w.Code)
}

func TestExploreSkillCatalogOnlyListsPublishedPublicSources(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	agenthttp.
		RegisterSkillCatalog(r.Group("/api"), nil, func(_ context.Context, project uuid.UUID) ([]domain.SkillVersion, error) {
			require.Equal(t, uuid.Nil, project)
			return []domain.SkillVersion{
				{Name: "published", SourceKind: "builtin", Enabled: true},
				{Name: "published-marketplace", SourceKind: "marketplace", Enabled: true},
				{Name: "disabled", SourceKind: "builtin"},
				{Name: "operator-mounted", SourceKind: "mounted", Enabled: true},
				{Name: "project-package", SourceKind: "project", Enabled: true},
				{Name: "private-package", SourceKind: "private", Enabled: true},
			}, nil
		})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/api/skills/catalog", nil))
	require.Equal(t, 200, w.Code)
	var items []domain.SkillVersion
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &items))
	require.Len(t, items, 2)
	require.Equal(t, "published", items[0].Name)
	require.Equal(t, "published-marketplace", items[1].Name)
}
