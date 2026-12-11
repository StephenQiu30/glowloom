package http

import (
	"context"
	"strconv"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// InformationQuery returns project metadata and a page of canvas accounting facts.
type InformationQuery interface {
	Read(context.Context, identity.Principal, uuid.UUID, int, int) (application.CanvasInformation, error)
}

// InformationHandler adapts the canvas information query to the public API.
type InformationHandler struct{ query InformationQuery }

// RegisterInformation attaches the canvas information endpoint to the protected router.
func RegisterInformation(group *gin.RouterGroup, query InformationQuery) {
	group.GET("/canvases/:id/information", (&InformationHandler{query: query}).Read)
}

// Information returns current canvas metadata and its settled accounting facts.
// @Summary 画布项目信息与费用明细
// @ID getCanvasInformation
// @Tags canvases
// @Produce json
// @Param id path string true "画布UUID"
// @Param page query integer false "明细页，从1开始" minimum(1) maximum(10000)
// @Param page_size query integer false "每页数量，默认20" minimum(1) maximum(100)
// @Success 200 {object} application.CanvasInformation
// @Failure 403 {object} httpapi.Problem
// @Failure 404 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Failure 503 {object} httpapi.Problem
// @Router /api/canvases/{id}/information [get]
func (h *InformationHandler) Read(c *gin.Context) {
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	page, err := strconv.Atoi(c.DefaultQuery("page", "1"))
	if err != nil {
		httpapi.WriteProblem(c, 422, "invalid_request", nil)
		return
	}
	size, err := strconv.Atoi(c.DefaultQuery("page_size", "20"))
	if err != nil {
		httpapi.WriteProblem(c, 422, "invalid_request", nil)
		return
	}
	result, err := h.query.Read(c.Request.Context(), identityhttp.Principal(c), id, page, size)
	if err != nil {
		writeError(c, err)
		return
	}
	c.JSON(200, result)
}
