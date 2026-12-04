package http

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/gin-gonic/gin"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// CenterService supplies authenticated investigation reads and transitions.
type CenterService interface {
	Read(context.Context, identity.Principal, domain.CenterFilter, bool) (domain.CenterPage, error)
	Analytics(context.Context, identity.Principal, domain.CenterFilter) (domain.CenterCallAnalytics, error)
	Change(context.Context, identity.Principal, domain.CenterCommand) error
}

// WebSource acknowledges BFF events after durable ingestion.
type WebSource interface {
	StoreWeb(context.Context, domain.WebReceipt) error
}
type centerHandler struct {
	svc   CenterService
	clock func() time.Time
}

// RegisterCenter mounts the diagnostic workbench on the authenticated route group.
func RegisterCenter(g *gin.RouterGroup, s CenterService, clock func() time.Time) {
	h := centerHandler{s, clock}
	g.GET("/platform/log-center", h.read)
	g.GET("/platform/log-center/analytics", h.analytics)
	g.GET("/platform/log-center/export", h.export)
	g.POST("/platform/log-center/investigations", h.change)
}

// @ID readLogCenter
// @Summary readLogCenter
// @Tags logCenter
// @Produce json
// @Param environment query string false "environment"
// @Param lookup query string false "lookup"
// @Param group query string false "group"
// @Param from query string false "from"
// @Param to query string false "to"
// @Param service query string false "service"
// @Param outcome query string false "outcome"
// @Param min_ms query string false "Minimum observed step duration in milliseconds"
// @Param q query string false "q"
// @Param cursor query string false "cursor"
// @Success 200 {object} domain.CenterPage
// @Router /api/platform/log-center [get]
func (h centerHandler) read(c *gin.Context) { h.page(c, false) }

// @ID getLogCenterAnalytics
// @Summary getLogCenterAnalytics
// @Tags logCenter
// @Produce json
// @Param environment query string false "environment"
// @Param from query string false "from"
// @Param to query string false "to"
// @Param service query string false "service"
// @Param outcome query string false "outcome"
// @Success 200 {object} domain.CenterCallAnalytics
// @Router /api/platform/log-center/analytics [get]
func (h centerHandler) analytics(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if len(c.Request.URL.RawQuery) > 4096 {
		problem(c, domain.ErrInvalidFilter)
		return
	}
	v, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		problem(c, domain.ErrInvalidFilter)
		return
	}
	f, err := domain.ParseCenterFilter(v, h.clock())
	if problem(c, err) {
		return
	}
	out, err := h.svc.Analytics(c.Request.Context(), identityhttp.Principal(c), f)
	if !problem(c, err) {
		c.JSON(200, out)
	}
}

// @ID exportLogCenter
// @Summary exportLogCenter
// @Tags logCenter
// @Produce json
// @Param environment query string false "environment"
// @Param lookup query string false "lookup"
// @Param group query string false "group"
// @Param from query string false "from"
// @Param to query string false "to"
// @Param service query string false "service"
// @Param outcome query string false "outcome"
// @Param min_ms query string false "Minimum observed step duration in milliseconds"
// @Param q query string false "q"
// @Param cursor query string false "cursor"
// @Success 200 {object} domain.CenterPage
// @Router /api/platform/log-center/export [get]
func (h centerHandler) export(c *gin.Context) { h.page(c, true) }
func (h centerHandler) page(c *gin.Context, export bool) {
	c.Header("Cache-Control", "private, no-store")
	if len(c.Request.URL.RawQuery) > 8192 {
		problem(c, domain.ErrInvalidFilter)
		return
	}
	v, err := url.ParseQuery(c.Request.URL.RawQuery)
	if err != nil {
		problem(c, domain.ErrInvalidFilter)
		return
	}
	f, err := domain.ParseCenterFilter(v, h.clock())
	if problem(c, err) {
		return
	}
	out, err := h.svc.Read(c.Request.Context(), identityhttp.Principal(c), f, export)
	if !problem(c, err) {
		c.JSON(200, out)
	}
}

// @ID changeLogInvestigation
// @Summary changeLogInvestigation
// @Tags logCenter
// @Accept json
// @Param body body domain.CenterCommand true "Investigation transition"
// @Success 204
// @Router /api/platform/log-center/investigations [post]
func (h centerHandler) change(c *gin.Context) {
	var cmd domain.CenterCommand
	if !strictBody(c, &cmd) {
		return
	}
	e := h.svc.Change(c.Request.Context(), identityhttp.Principal(c), cmd)
	if errors.Is(e, domain.ErrConflict) {
		httpapi.WriteProblem(c, 409, "investigation_conflict", nil)
		return
	}
	if !problem(c, e) {
		c.Status(204)
	}
}
func strictBody(c *gin.Context, v any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 2048))
	decoder.DisallowUnknownFields()
	if decoder.Decode(v) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		problem(c, domain.ErrInvalidFilter)
		return false
	}
	return true
}

// RegisterWebSource accepts a single, strictly typed BFF receipt on the internal listener.
func RegisterWebSource(g *gin.Engine, source WebSource, token string, clock func() time.Time) {
	if len(token) < 32 {
		return
	}
	g.POST("/internal/log-center/web", func(c *gin.Context) {
		if subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+token)) != 1 {
			c.Status(403)
			return
		}
		var input domain.WebReceipt
		if !strictBody(c, &input) {
			return
		}
		now := clock()
		if !input.Valid(now) {
			problem(c, domain.ErrInvalidFilter)
			return
		}
		err := source.StoreWeb(c.Request.Context(), input)
		if errors.Is(err, domain.ErrConflict) {
			c.Status(409)
			return
		}
		if !problem(c, err) {
			c.Status(204)
		}
	})
}
