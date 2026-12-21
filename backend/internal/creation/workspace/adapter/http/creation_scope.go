package http

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RequireCreationScope binds only content routes to an explicit requested scope.
// Consumers must repeat the exact session/scope check in their own transaction.
func RequireCreationScope(scopes application.RequestScopeResolver) gin.HandlerFunc {
	return func(c *gin.Context) {
		raw := c.GetHeader("X-Creation-Scope")
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || id.String() != raw {
			httpapi.WriteProblem(c, 422, "invalid_creation_scope", nil)
			c.Abort()
			return
		}
		if scopes == nil {
			httpapi.WriteProblem(c, 503, "dependency_unavailable", nil)
			c.Abort()
			return
		}
		actor := identityhttp.Principal(c)
		write := requiresCreationWrite(c.Request.Method, c.FullPath())
		scope, err := scopes.Resolve(c.Request.Context(), actor, id, write)
		if err != nil {
			writeError(c, err)
			c.Abort()
			return
		}
		if scope.ID != id || scope.PhysicalScopeID == uuid.Nil {
			httpapi.WriteProblem(c, 503, "dependency_unavailable", nil)
			c.Abort()
			return
		}
		actor.ScopeID, actor.OrgID = scope.ID, scope.PhysicalScopeID
		c.Set("principal", actor)
		c.Header("Cache-Control", "private, no-store")
		c.Next()
	}
}

// Originals and exports require a writable membership even for GET/HEAD.
// Only the registered route pattern is inspected, never raw paths or query strings.
func requiresCreationWrite(method, route string) bool {
	switch method {
	case http.MethodOptions:
		return false
	case http.MethodGet, http.MethodHead:
		switch route[strings.LastIndexByte(route, '/')+1:] {
		case "original", "download", "export", "subtitles", "media-export-launch":
			return true
		case "preview":
			// The pending export and depth review URLs refer to the original artefact.
			return strings.Contains(route, "/media-exports/") || strings.Contains(route, "/media-depths/")
		case "text":
			return strings.Contains(route, "/operations/")
		}
		return false
	case http.MethodPost:
		// Resolving an existing container is a read. EnsureIndependentCreation
		// requires current write authority before ever creating a missing one.
		return !strings.HasSuffix(route, "/creation-context")
	default:
		return true
	}
}
