package http

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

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
	a, id, ok := h.shotTarget(c)
	if !ok {
		return
	}
	result, err := h.shotDrafts.PrepareShotVideo(c.Request.Context(), a, id)
	send(c, result, err)
}

// PrepareShotImage opens the selected shot's editable first-frame input.
// @Summary 准备或重开分镜的首帧图片草稿
// @ID prepareAgentShotImage
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "分镜交付运行UUID"
// @Param node path string true "分镜节点UUID"
// @Success 200 {object} app.ShotImageDraft
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/shot-drafts/{node}/image [post]
func (h *PublicHandler) PrepareShotImage(c *gin.Context) {
	a, id, ok := h.shotTarget(c)
	if !ok {
		return
	}
	result, err := h.shotDrafts.PrepareShotImage(c.Request.Context(), a, id)
	send(c, result, err)
}

// ShotDrafts only prepares editable nodes. Neither action authorizes generation.
type ShotDrafts interface {
	PrepareShotVideo(context.Context, domain.Authority, uuid.UUID) (app.ShotVideoDraft, error)
	PrepareShotImage(context.Context, domain.Authority, uuid.UUID) (app.ShotImageDraft, error)
}

func (h *PublicHandler) shotTarget(c *gin.Context) (domain.Authority, uuid.UUID, bool) {
	if _, ok := h.scope(c, true); !ok {
		return domain.Authority{}, uuid.Nil, false
	}
	a, ok := h.authority(c)
	if !ok {
		return a, uuid.Nil, false
	}
	id, ok := httpapi.PathUUID(c, "node")
	if !ok {
		return a, id, false
	}
	if h.shotDrafts == nil {
		send(c, nil, domain.ErrUnavailable)
		return a, id, false
	}
	return a, id, true
}
