package http

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

// WithCorrectionProof enables session-bound platform corrections.
func (h *Handler) WithCorrectionProof(proof pg.CorrectionProof) *Handler {
	h.correctionProof = proof
	return h
}

// @Summary 按请求或流水号核对原始扣费
// @ID getAdminCreditSettlement
// @Tags ai-gateway
// @Produce json
// @Param id path string true "请求号或原结算流水号"
// @Success 200 {object} domain.CreditSettlement
// @Router /api/ai/admin/credits/settlements/{id} [get]
func (h *Handler) creditSettlement(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).CreditSettlement(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 更正已核实的整笔积分扣费
// @ID correctAdminCreditSettlement
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param id path string true "原请求号"
// @Param body body domain.CreditCorrectionRequest true "已核实的结算和原因"
// @Success 200 {object} domain.CreditSettlement
// @Router /api/ai/admin/credits/settlements/{id}/correction [post]
func (h *Handler) correctSettlement(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, err := uuid.Parse(c.Param("id"))
	command, keyErr := uuid.Parse(c.GetHeader("Idempotency-Key"))
	var in domain.CreditCorrectionRequest
	if err != nil || keyErr != nil || bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).CorrectCredits(c.Request.Context(), id, command, in, h.correctionProof)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
