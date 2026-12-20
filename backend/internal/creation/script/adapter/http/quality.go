package http

import (
	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RegisterQuality accepts a platform administrator resolver and reuses script access.
// @Summary 获取指定项目的剧本解析质量
// @ID getProjectParsingQuality
// @Tags agent-governance
// @Produce json
// @Param pid path string true "项目 ID"
// @Success 200 {object} application.ParsingQuality
// @Router /api/platform/agent-quality/projects/{pid} [get]
func RegisterQuality(g *gin.RouterGroup, source application.QualityReader, resolveAdmin ActorResolver) {
	g.GET("/platform/agent-quality/projects/:pid", func(c *gin.Context) {
		actor, err := resolveActor(c, resolveAdmin)
		if err != nil {
			scriptProblem(c, err)
			return
		}
		pid, ok := httpapi.PathUUID(c, "pid")
		if !ok {
			return
		}
		out, err := source.ParsingQuality(c.Request.Context(), actor, pid)
		if err != nil {
			scriptProblem(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		c.JSON(200, out)
	})
}
