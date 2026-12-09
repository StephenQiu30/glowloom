package canvas

import (
	"context"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	canvashttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/http"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type canvasRegistration func(context.Context, uuid.UUID) (app.Location, error)

// RegisterIndependentDocuments serves the editor's current same-origin document
// routes using the same business handlers and a Canvas-owned authorizer.
func RegisterIndependentDocuments(api *gin.RouterGroup, database *gorm.DB, origin string, store *pgcanvas.Store, authority *AuthorityClient, notify func(uuid.UUID)) {
	docs := canvashttp.NewHandler(app.NewService(store)).WithNotification(notify)
	project := canvasDocumentAdmission(origin, "pid", store.ProjectRegistration, authority)
	document := canvasDocumentAdmission(origin, "id", store.DocumentRegistration, authority)
	deletion := canvasDocumentAdmission(origin, "id", store.DeletedDocumentRegistration, authority)
	api.GET("/projects/:pid/canvases", project, docs.List)
	api.POST("/projects/:pid/canvases", project, docs.Create)
	api.GET("/canvases/:id", document, docs.Get)
	api.PATCH("/canvases/:id", document, docs.Rename)
	api.DELETE("/canvases/:id", deletion, docs.Delete)
	api.GET("/canvases/:id/director-recovery/:nid", document, docs.ReadDirectorRecovery)
	api.PUT("/canvases/:id/director-recovery/:nid", document, docs.SaveDirectorRecovery)
	api.DELETE("/canvases/:id/director-recovery/:nid", document, docs.DeleteDirectorRecovery)
	assistant := app.NewAssistant(pgcanvas.NewAssistantStore(database, pgcanvas.IndependentProjectAccess))
	canvashttp.NewAssistantHandler(assistant).Register(api.Group("", document))
}

func canvasDocumentAdmission(origin, param string, locate canvasRegistration, authority *AuthorityClient) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		id, ok := httpapi.PathUUID(c, param)
		if !ok {
			c.Abort()
			return
		}
		request := c.Request.Clone(c.Request.Context())
		write := request.Method != http.MethodGet
		csrf := request.Header.Get("X-CSRF-Token")
		supplied := request.Header.Get("Origin")
		if (write && (csrf == "" || supplied == "")) || (supplied != "" && supplied != origin) {
			httpapi.WriteProblem(c, http.StatusForbidden, "origin_or_csrf_invalid", nil)
			c.Abort()
			return
		}
		_, cookieCSRF, err := identityhttp.SocketAccessCredentials(request, strings.HasPrefix(origin, "https://"))
		if err != nil {
			writeLocationError(c, err)
			c.Abort()
			return
		}
		if !write {
			csrf = cookieCSRF
			request.Header.Set("Origin", origin)
		}
		location, err := locate(request.Context(), id)
		if err != nil {
			writeLocationError(c, err)
			c.Abort()
			return
		}
		if request.Header.Get("X-Creation-Scope") != location.ScopeID.String() {
			httpapi.WriteProblem(c, http.StatusNotFound, "not_found", nil)
			c.Abort()
			return
		}
		access, err := authority.AuthorizeProjectSocket(request.Context(), request, location.CanvasID, location.ProjectID, location.ScopeID, csrf)
		if err != nil {
			writeLocationError(c, err)
			c.Abort()
			return
		}
		if write && !access.Writable {
			httpapi.WriteProblem(c, http.StatusForbidden, "forbidden", nil)
			c.Abort()
			return
		}
		identityhttp.SetPrincipal(c, access.Actor)
		c.Request = request.WithContext(app.WithAccessAdmission(request.Context(), access))
		c.Next()
	}
}
