package http

import (
	"context"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type listPrivateSkills struct{ SkillStore }

func (listPrivateSkills) ListSkills(context.Context, identity.Principal, uuid.UUID) ([]domain.SkillVersion, error) {
	return []domain.SkillVersion{{Name: "installed"}}, nil
}

func TestListSkillsReportsBuiltinCatalogFailure(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterSkillManagement(r.Group(""), listPrivateSkills{}, func(context.Context, uuid.UUID) ([]domain.SkillVersion, error) {
		return nil, domain.ErrUnavailable
	})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/projects/"+uuid.NewString()+"/agent/skills", nil))
	require.Equal(t, 503, w.Code)
}
