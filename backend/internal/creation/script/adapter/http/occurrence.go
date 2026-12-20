package http

import (
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type sceneReviewHTTP struct {
	source  application.OccurrenceOwner
	resolve ActorResolver
}

// RegisterOccurrences keeps creator decisions outside the read-only model tool.
func RegisterOccurrences(g *gin.RouterGroup, source application.OccurrenceOwner, resolve ActorResolver) {
	h := sceneReviewHTTP{source, resolve}
	group := g.Group("/projects/:pid/script-occurrences")
	group.POST("/query", h.query)
	group.GET("/:structure/:scene", h.sheet)
	group.POST("/decisions", h.decide)
}
func (h sceneReviewHTTP) scope(c *gin.Context) (application.Actor, uuid.UUID, bool) {
	c.Header("Cache-Control", "no-store")
	actor, err := resolveActor(c, h.resolve)
	if err != nil {
		scriptProblem(c, err)
		return actor, uuid.Nil, false
	}
	id, ok := httpapi.PathUUID(c, "pid")
	return actor, id, ok
}

// @Summary 按主体或集场查询已核对关系与待核范围
// @ID queryScriptOccurrences
// @Tags script-occurrence
// @Accept json
// @Produce json
// @Param pid path string true "项目 ID"
// @Param body body application.OccurrenceQuery true "查询条件"
// @Success 200 {object} application.OccurrencePage
// @Router /api/projects/{pid}/script-occurrences/query [post]
func (h sceneReviewHTTP) query(c *gin.Context) {
	a, p, ok := h.scope(c)
	var q application.OccurrenceQuery
	if !ok || !readJSON(c, &q) {
		return
	}
	page, err := h.source.Occurrences(c.Request.Context(), a, p, q)
	if err != nil {
		scriptProblem(c, err)
		return
	}
	c.JSON(200, page)
}

// @Summary 打开指定场的核对清单、原句和候选身份
// @ID getScriptOccurrenceSheet
// @Tags script-occurrence
// @Produce json
// @Param pid path string true "项目 ID"
// @Param structure path string true "已确认结构 ID"
// @Param scene path string true "场次键"
// @Success 200 {object} application.ReviewSheet
// @Router /api/projects/{pid}/script-occurrences/{structure}/{scene} [get]
func (h sceneReviewHTTP) sheet(c *gin.Context) {
	a, p, ok := h.scope(c)
	if !ok {
		return
	}
	structure, ok := httpapi.PathUUID(c, "structure")
	if !ok {
		return
	}
	scene, ok := httpapi.PathUUID(c, "scene")
	if !ok {
		return
	}
	sheet, err := h.source.SceneSheet(c.Request.Context(), a, p, structure, scene)
	if err != nil {
		scriptProblem(c, err)
		return
	}
	c.JSON(200, sheet)
}

// @Summary 保存当前场的人工判断和逐字依据
// @ID decideScriptOccurrences
// @Tags script-occurrence
// @Accept json
// @Produce json
// @Param pid path string true "项目 ID"
// @Param body body application.ReviewCommand true "核对决定"
// @Success 200 {object} application.ReviewReceipt
// @Router /api/projects/{pid}/script-occurrences/decisions [post]
func (h sceneReviewHTTP) decide(c *gin.Context) {
	a, p, ok := h.scope(c)
	var in application.ReviewCommand
	if !ok || !readJSON(c, &in) {
		return
	}
	receipt, err := h.source.DecideScene(c.Request.Context(), a, p, in)
	if err != nil {
		scriptProblem(c, err)
		return
	}
	c.JSON(200, receipt)
}
