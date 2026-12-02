package http

import (
	"github.com/gin-gonic/gin"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// ShotFieldChoice records whether the author accepts the proposed field change.
type ShotFieldChoice struct {
	Decision string `json:"decision" binding:"required" enums:"adopted,discarded"`
}

// GetShotField returns the original proposal's current decision.
// @Summary 读取单镜字段修改决定
// @ID getAgentShotField
// @Tags Agent
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param proposal path string true "建议回执UUID"
// @Success 200 {object} app.ShotFieldDecision
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/shot-fields/{proposal} [get]
func (h *PublicHandler) GetShotField(c *gin.Context) { h.shotFieldAction(c, "") }

// DecideShotField adopts or discards one persisted field proposal.
// @Summary 采用或放弃单镜字段建议
// @ID decideAgentShotField
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目UUID"
// @Param sid path string true "会话UUID"
// @Param rid path string true "运行UUID"
// @Param proposal path string true "建议回执UUID"
// @Param body body ShotFieldChoice true "作者决定"
// @Success 200 {object} app.ShotFieldDecision
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/shot-fields/{proposal} [post]
func (h *PublicHandler) DecideShotField(c *gin.Context) {
	var choice ShotFieldChoice
	if !decodeConversation(c, &choice) {
		return
	}
	if choice.Decision != "adopted" && choice.Decision != "discarded" {
		send(c, nil, domain.ErrInvalid)
		return
	}
	h.shotFieldAction(c, choice.Decision)
}

func (h *PublicHandler) shotFieldAction(c *gin.Context, choice string) {
	if _, ok := h.scope(c, choice != ""); !ok {
		return
	}
	a, ok := h.authority(c)
	if !ok {
		return
	}
	id, ok := httpapi.PathUUID(c, "proposal")
	if !ok {
		return
	}
	if h.shotField == nil {
		send(c, nil, domain.ErrUnavailable)
		return
	}
	var result app.ShotFieldDecision
	result, err := h.shotField(c.Request.Context(), a, id, choice)
	send(c, result, err)
}
