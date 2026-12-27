package datacenter

import (
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// Register mounts the data center on the authenticated API group.
func (s Store) Register(g *gin.RouterGroup) {
	g.GET("/platform/data-center", s.report)
	g.GET("/platform/data-center/monitoring", s.monitoring)
	g.GET("/platform/data-center/task-usage", s.platformTaskUsage)
	g.GET("/teams/:id/task-usage", s.teamTaskUsage)
	g.POST("/platform/data-center/views", s.save)
	g.GET("/platform/data-center/views/:id", s.resolve)
	g.GET("/platform/data-center/exports/:id", s.download)
}
func respond(c *gin.Context, v any, err error) {
	c.Header("Cache-Control", "private, no-store")
	switch {
	case err == nil:
		c.JSON(200, v)
	case errors.Is(err, identity.ErrSessionInvalid):
		httpapi.WriteProblem(c, 401, "session_invalid", nil)
	case errors.Is(err, identity.ErrForbidden):
		httpapi.WriteProblem(c, 403, "forbidden", nil)
	case errors.Is(err, errExpired):
		httpapi.WriteProblem(c, 410, "snapshot_expired", nil)
	case errors.Is(err, errFilter):
		httpapi.WriteProblem(c, 422, "invalid_request", nil)
	case errors.Is(err, errCapacity):
		httpapi.WriteProblem(c, 413, "report_limit_exceeded", nil)
	case errors.Is(err, errPending):
		httpapi.WriteProblem(c, 503, "publication_pending", nil)
	default:
		httpapi.WriteProblem(c, 503, "dependency_unavailable", nil)
	}
}

// @Summary Read an authorized business analytics publication
// @ID readDataCenter
// @Tags dataCenter
// @Produce json
// @Param from query string false "from"
// @Param to query string false "to"
// @Param zone query string false "zone"
// @Param compare query string false "compare"
// @Param organization query string false "Organization UUID"
// @Param space_type query string false "personal or team"
// @Param scope query string false "scope"
// @Param project query string false "project"
// @Param origin query string false "origin"
// @Param model query string false "model"
// @Param modality query string false "modality"
// @Param dimension query string false "dimension"
// @Param unit query string false "unit"
// @Param interval query string false "interval"
// @Param metric query string false "metric"
// @Param group query string false "group"
// @Param day query string false "day"
// @Param period query string false "period"
// @Param lookup query string false "lookup"
// @Param window query int false "Observation days"
// @Param generation query int false "Fixed publication"
// @Param page query int false "Zero-based receipt page"
// @Success 200 {object} Report
// @Failure 403 {object} httpapi.Problem
// @Router /api/platform/data-center [get]
func (s Store) report(c *gin.Context) {
	out, e := s.Report(c.Request.Context(), identityhttp.Principal(c), c.Request.URL.Query())
	respond(c, out, e)
}

// @Summary Read platform task usage
// @ID readPlatformTaskUsage
// @Tags dataCenter
// @Produce json
// @Param from query string false "First calendar day"
// @Param to query string false "Last calendar day"
// @Param zone query string false "Time zone"
// @Param kind query string false "Task category: image, video or text"
// @Param search query string false "Member, project or canvas name or ID"
// @Param generation query int false "Fixed publication"
// @Param page query int false "Zero-based page"
// @Param organization query string false "Organization UUID"
// @Param space_type query string false "Personal or team"
// @Param scope query string false "Scope UUID"
// @Param project query string false "Project UUID"
// @Param origin query string false "Origin"
// @Param model query string false "Model UUID"
// @Param modality query string false "Model capability"
// @Success 200 {object} TaskUsageReport
// @Failure 403 {object} httpapi.Problem
// @Router /api/platform/data-center/task-usage [get]
func (s Store) platformTaskUsage(c *gin.Context) {
	out, err := s.TaskUsage(c.Request.Context(), identityhttp.Principal(c), nil, c.Request.URL.Query())
	respond(c, out, err)
}

// @Summary Read task usage for a team the caller administers
// @ID readTeamTaskUsage
// @Param id path string true "Team UUID"
// @Tags dataCenter
// @Produce json
// @Param from query string false "First calendar day"
// @Param to query string false "Last calendar day"
// @Param zone query string false "Time zone"
// @Param kind query string false "Task category: image, video or text"
// @Param search query string false "Member, project or canvas name or ID"
// @Param generation query int false "Fixed publication"
// @Param page query int false "Zero-based page"
// @Success 200 {object} TaskUsageReport
// @Failure 403 {object} httpapi.Problem
// @Router /api/teams/{id}/task-usage [get]
func (s Store) teamTaskUsage(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		respond(c, nil, errFilter)
		return
	}
	out, err := s.TaskUsage(c.Request.Context(), identityhttp.Principal(c), &id, c.Request.URL.Query())
	respond(c, out, err)
}

// @Summary Save a fixed view, rolling view or bounded export
// @ID saveDataCenterView
// @Tags dataCenter
// @Accept json
// @Produce json
// @Param body body ReferenceRequest true "Report selection"
// @Success 200 {object} Reference
// @Router /api/platform/data-center/views [post]
func (s Store) save(c *gin.Context) {
	var in ReferenceRequest
	c.Header("Cache-Control", "private, no-store")
	if !httpapi.Decode(c, &in) {
		return
	}
	out, e := s.Save(c.Request.Context(), identityhttp.Principal(c), in)
	respond(c, out, e)
}

// @Summary Resolve an authorized report view
// @ID openDataCenterView
// @Tags dataCenter
// @Produce json
// @Param id path string true "Opaque reference"
// @Success 200 {object} Reference
// @Router /api/platform/data-center/views/{id} [get]
func (s Store) resolve(c *gin.Context) {
	id, e := uuid.Parse(c.Param("id"))
	if e != nil {
		respond(c, nil, errFilter)
		return
	}
	out, _, e := s.Resolve(c.Request.Context(), identityhttp.Principal(c), id, false)
	respond(c, out, e)
}

// @Summary Download a report after rechecking its live grants
// @ID downloadDataCenterExport
// @Tags dataCenter
// @Produce json
// @Param id path string true "Opaque owner-bound export"
// @Success 200 {object} ExportFile
// @Router /api/platform/data-center/exports/{id} [get]
func (s Store) download(c *gin.Context) {
	id, e := uuid.Parse(c.Param("id"))
	if e != nil {
		respond(c, nil, errFilter)
		return
	}
	_, file, e := s.Resolve(c.Request.Context(), identityhttp.Principal(c), id, true)
	respond(c, file, e)
}
