package http

import (
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// SubmitRunInput accepts only text, scoped to the active Pi invocation.
// @Summary 纠偏当前创作或排队追问
// @ID submitRunInput
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param sid path string true "会话 UUID"
// @Param rid path string true "运行 UUID"
// @Param input body runtimeclient.RunInput true "运行中输入"
// @Success 202 {object} runtimeclient.RunInputReceipt
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/inputs [post]
func (h *PublicHandler) SubmitRunInput(c *gin.Context) {
	a, ok := h.authority(c)
	if !ok {
		return
	}
	if _, ok = h.scope(c, true); !ok {
		return
	}
	var in runtimeclient.RunInput
	if !httpapi.DecodeLimit(c, &in, 32<<10) {
		return
	}
	in.Content = strings.TrimSpace(in.Content)
	if in.RequestID == uuid.Nil || in.Attempt == uuid.Nil || (in.Mode != "steer" && in.Mode != "follow_up") ||
		in.Content == "" || !utf8.ValidString(in.Content) || strings.ContainsRune(in.Content, 0) || utf8.RuneCountInString(in.Content) > 4000 {
		send(c, nil, domain.ErrInvalid)
		return
	}
	in.ReplayOnly = a.Terminal || a.Barrier
	h.proxy(c, "submitRunInput", a.Scope, in)
}
