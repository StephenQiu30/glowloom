package canvas

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RegisterIndependentLocation resolves a shared link through the owning Canvas
// database before Backend checks the actor against the resource's actual scope.
func RegisterIndependentLocation(group *gin.RouterGroup, origin string, store *pgcanvas.Store, authority *AuthorityClient) {
	group.GET("/canvas-locations/:id", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		id, ok := httpapi.PathUUID(c, "id")
		if !ok {
			return
		}
		request := c.Request.Clone(c.Request.Context())
		if supplied := request.Header.Get("Origin"); supplied != "" && supplied != origin {
			httpapi.WriteProblem(c, http.StatusForbidden, "origin_forbidden", nil)
			return
		}
		_, csrf, err := identityhttp.SocketAccessCredentials(request, strings.HasPrefix(origin, "https://"))
		if err != nil {
			writeLocationError(c, err)
			return
		}
		location, err := store.DocumentRegistration(request.Context(), id)
		if err != nil {
			writeLocationError(c, err)
			return
		}
		request.Header.Set("Origin", origin)
		access, err := authority.AuthorizeProjectSocket(request.Context(), request, id, location.ProjectID, location.ScopeID, csrf)
		if err == nil {
			err = store.ConfirmReadAdmission(request.Context(), access)
		}
		if err != nil {
			writeLocationError(c, err)
			return
		}
		c.JSON(http.StatusOK, location)
	})
}

func writeLocationError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, identity.ErrAccessExpired):
		httpapi.WriteProblem(c, http.StatusUnauthorized, "access_expired", nil)
	case errors.Is(err, identity.ErrSessionInvalid):
		httpapi.WriteProblem(c, http.StatusUnauthorized, "session_invalid", nil)
	case errors.Is(err, app.ErrNotFound), errors.Is(err, identity.ErrForbidden):
		httpapi.WriteProblem(c, http.StatusNotFound, "not_found", nil)
	default:
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "dependency_unavailable", nil)
	}
}
