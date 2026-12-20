package http

import (
	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type inventoryHTTP struct {
	source  *application.InventoryService
	resolve ActorResolver
}

// RegisterSceneInventory accepts a complete classification of the live source
// only. There is no public path for posting arbitrary historical structure JSON.
func RegisterSceneInventory(g *gin.RouterGroup, source *application.InventoryService, resolve ActorResolver) {
	h := inventoryHTTP{source, resolve}
	g.GET("/projects/:pid/script-occurrences/inventory/:eid/lines", h.preview)
	g.POST("/projects/:pid/script-occurrences/inventory/confirm-lines", h.confirm)
}

// @Summary 核对已采用分集的原文行和分类
// @ID previewEpisodeLines
// @Tags script-occurrence
// @Produce json
// @Param pid path string true "项目 ID"
// @Param eid path string true "分集 ID"
// @Success 200 {object} application.InventoryPreview
// @Router /api/projects/{pid}/script-occurrences/inventory/{eid}/lines [get]
func (h inventoryHTTP) preview(c *gin.Context) {
	a, p, ok := (sceneReviewHTTP{resolve: h.resolve}).scope(c)
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "eid")
	if !ok {
		return
	}
	result, err := h.source.Preview(c.Request.Context(), a, p, id)
	if err != nil {
		scriptProblem(c, err)
		return
	}
	c.JSON(200, result)
}

// @Summary 确认已采用分集的完整逐行分类
// @ID confirmEpisodeLines
// @Tags script-occurrence
// @Accept json
// @Produce json
// @Param pid path string true "项目 ID"
// @Param body body application.InventoryCommand true "已核对的行与分类"
// @Success 200 {object} application.StructureReceipt
// @Router /api/projects/{pid}/script-occurrences/inventory/confirm-lines [post]
func (h inventoryHTTP) confirm(c *gin.Context) {
	a, p, ok := (sceneReviewHTTP{resolve: h.resolve}).scope(c)
	var in application.InventoryCommand
	if !ok || !readJSON(c, &in) {
		return
	}
	result, err := h.source.Confirm(c.Request.Context(), a, p, in)
	if err != nil {
		scriptProblem(c, err)
		return
	}
	c.JSON(200, result)
}
