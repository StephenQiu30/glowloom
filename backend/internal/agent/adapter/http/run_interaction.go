package http

import (
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RunInteraction reads the latest non-financial question for the creator.
// @Summary 读取运行中的补充或审核请求
// @ID getRunInteraction
// @Tags Agent
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param sid path string true "会话 UUID"
// @Param rid path string true "运行 UUID"
// @Success 200 {object} runtimeclient.RunInteraction
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/interaction [get]
func (h *PublicHandler) RunInteraction(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	h.proxy(c, "getRunInteraction", a.Scope, nil)
}

// RespondRunInteraction never issues a grant, an operation command or a decision on a quote.
// @Summary 回复运行中的补充或审核请求
// @ID respondRunInteraction
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param sid path string true "会话 UUID"
// @Param rid path string true "运行 UUID"
// @Param input body runtimeclient.InteractionAnswer true "非付费交互答复"
// @Success 200 {object} runtimeclient.RunInteraction
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/interaction [post]
func (h *PublicHandler) RespondRunInteraction(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	if _, ok = h.scope(c, true); !ok {
		return
	}
	if a.Terminal || a.Barrier {
		send(c, nil, domain.ErrBlocked)
		return
	}
	var answer runtimeclient.InteractionAnswer
	if !httpapi.Decode(c, &answer) {
		return
	}
	if answer.InteractionID == uuid.Nil || answer.DecisionID == uuid.Nil || len(answer.OmitStepIDs) > 40 || len(answer.Answer) > 8000 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	h.proxy(c, "respondRunInteraction", a.Scope, answer)
}
