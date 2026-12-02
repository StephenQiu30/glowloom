package http

import (
	"github.com/gin-gonic/gin"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// PrepareShotVideo opens the selected shot's editable video input.
// @Summary 准备或重开分镜的视频生成草稿
// @ID prepareAgentShotVideo
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "分镜交付运行UUID"
// @Param node path string true "分镜节点UUID"
// @Success 200 {object} app.ShotVideoDraft
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/shot-drafts/{node}/video [post]
func (h *PublicHandler) PrepareShotVideo(c *gin.Context) {
	if _, ok := h.scope(c, false); !ok {
		return
	}
	a, ok := h.authority(c)
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "node")
	if !ok {
		return
	}
	if h.shotVideo == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	var result app.ShotVideoDraft
	result, err := h.shotVideo(c.Request.Context(), a, id)
	send(c, result, err)
}
