package http

import (
	"context"
	"encoding/hex"

	"github.com/gin-gonic/gin"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// SceneTimelineChoice identifies the exact three takes reviewed by the author.
type SceneTimelineChoice struct {
	Digest string `json:"digest" binding:"required"`
}

// WithSceneTimeline connects the public action to the authorized canvas writer.
func (h *PublicHandler) WithSceneTimeline(action func(context.Context, domain.Authority, string) (app.SceneTimeline, error)) *PublicHandler {
	h.sceneTimeline = action
	return h
}

// GetSceneTimeline reads the current three accepted takes.
// @Summary 核对本场三镜素材
// @ID getAgentSceneTimeline
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "分镜交付运行UUID"
// @Success 200 {object} app.SceneTimeline
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/scene-timeline [get]
func (h *PublicHandler) GetSceneTimeline(c *gin.Context) { h.sceneTimelineAction(c, "") }

// CreateSceneTimeline assembles the reviewed takes into an editable timeline.
// @Summary 按已核对的三镜素材创建时间线
// @ID createAgentSceneTimeline
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "分镜交付运行UUID"
// @Param body body SceneTimelineChoice true "核对结果摘要"
// @Success 200 {object} app.SceneTimeline
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/scene-timeline [post]
func (h *PublicHandler) CreateSceneTimeline(c *gin.Context) {
	var choice SceneTimelineChoice
	if !decodeConversation(c, &choice) {
		return
	}
	if raw, err := hex.DecodeString(choice.Digest); err != nil || len(raw) != 32 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	h.sceneTimelineAction(c, choice.Digest)
}

func (h *PublicHandler) sceneTimelineAction(c *gin.Context, digest string) {
	if _, ok := h.scope(c, false); !ok {
		return
	}
	a, ok := h.authority(c)
	if !ok {
		return
	}
	if h.sceneTimeline == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	result, err := h.sceneTimeline(c.Request.Context(), a, digest)
	send(c, result, err)
}
