package prompt_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	http "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type scopeFailureStore struct {
	application.DraftStore
	failure error
}

func (s scopeFailureStore) ListDrafts(_ context.Context, _ application.Actor, _ uuid.UUID, _ string) (application.DraftPage, error) {
	return application.DraftPage{}, s.failure
}
func TestScopeAuthorizationHTTPErrorChain(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, test := range []struct {
		name   string
		cause  error
		mapped error
		status int
		code   string
	}{
		{"removed membership", workspacesource.ErrScopeNotFound, application.ErrDraftNotFound, 404, "not_found"},
		{"inaccessible project", workspacesource.ErrProjectNotFound, application.ErrDraftNotFound, 404, "not_found"},
		{"revoked exact session", identity.ErrSessionInvalid, application.ErrSessionInvalid, 401, "unauthorized"},
		{"forbidden", identity.ErrForbidden, application.ErrForbidden, 403, "forbidden"},
		{"authority unavailable", workspacesource.ErrProjectDependencyUnavailable, nil, 503, "dependency_unavailable"},
	} {
		t.Run(test.name, func(t *testing.T) {
			failure := promptwire.AccessError(errors.Join(errors.New("consumer failure"), test.cause))
			if !errors.Is(failure, test.cause) || test.mapped != nil && !errors.Is(failure, test.mapped) {
				t.Fatalf("mapped error must preserve its original cause: %v", failure)
			}
			router := gin.New()
			http.NewDraftHandler(scopeFailureStore{failure: failure}, func(*gin.Context) (application.Actor, error) { return compilerActor(), nil }).Register(router.Group("/api"))
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), "GET", "/api/projects/"+uuid.NewString()+"/prompt-drafts", nil))
			if w.Code != test.status {
				t.Fatalf("status=%d want=%d body=%s", w.Code, test.status, w.Body.String())
			}
			var problem struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &problem); err != nil || problem.Code != test.code {
				t.Fatalf("problem code=%q want=%q err=%v body=%s", problem.Code, test.code, err, w.Body.String())
			}
		})
	}
}
