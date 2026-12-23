package http

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

// creditRecipients searches authorized grant targets.
// @Summary 搜索积分收款人或团队
// @ID searchAiCreditRecipients
// @Tags ai-gateway
// @Produce json
// @Param q query string false "名称或账号"
// @Param kind query string false "发放对象类型" Enums(personal, team)
// @Success 200 {array} pg.CreditRecipient
// @Router /api/ai/admin/credits/recipients [get]
func (h *Handler) creditRecipients(c *gin.Context) {
	rows, err := h.store(identityhttp.Principal(c)).CreditRecipients(c.Request.Context(), c.Query("q"), c.Query("kind"))
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, rows)
}

// credits 提交积分赠送单.
// @Summary 发放赠送积分
// @ID issueAiCreditGrant
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body domain.CreditGrantInput true "赠送凭证与受款空间"
// @Success 201 {object} domain.CreditGrantOrder
// @Router /api/ai/admin/credits/issue [post]
func (h *Handler) credits(c *gin.Context) {
	var in domain.CreditGrantInput
	if err := bindOnboarding(c, 4096, &in); err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).SubmitCreditGrant(c.Request.Context(), in)
	if err != nil {
		problem(c, err)
		return
	}
	if h.heatmapCache != nil {
		_ = h.heatmapCache.InvalidateScope(c.Request.Context(), in.ScopeID)
	}
	c.JSON(http.StatusCreated, out)
}

// issuePendingCredits completes an existing pending grant.
// @Summary 发放已有待处理赠送单
// @ID issuePendingAiCreditGrant
// @Tags ai-gateway
// @Produce json
// @Param id path string true "赠送单 ID"
// @Success 200 {object} domain.CreditGrantOrder
// @Router /api/ai/admin/credits/{id}/issue [post]
func (h *Handler) issuePendingCredits(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	order, err := h.store(identityhttp.Principal(c)).IssuePendingGrant(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	if h.heatmapCache != nil {
		_ = h.heatmapCache.InvalidateScope(c.Request.Context(), order.ScopeID)
	}
	c.JSON(http.StatusOK, order)
}

// withdrawCredits 撤回本人提交的待处理赠送单.
// @Summary 撤回待处理积分赠送单
// @ID withdrawAiCreditGrant
// @Tags ai-gateway
// @Produce json
// @Param id path string true "赠送单 ID"
// @Success 200 {object} domain.CreditGrantOrder
// @Router /api/ai/admin/credits/{id}/withdraw [post]
func (h *Handler) withdrawCredits(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	order, err := h.store(identityhttp.Principal(c)).WithdrawCreditGrant(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	if h.heatmapCache != nil {
		_ = h.heatmapCache.InvalidateScope(c.Request.Context(), order.ScopeID)
	}
	c.JSON(http.StatusOK, order)
}

// reconcile 按原供应商证据处理未知调用.
// @Summary 按原供应商证据处理未知调用
// @ID reconcileAiRequest
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body object true "合同或协议原始 JSON；仅支持明确公布的字段"
// @Success 200 {object} object
// @Router /api/ai/admin/reconciliations [post]
func (h *Handler) reconcile(c *gin.Context) {
	var in pg.Reconciliation
	if c.ShouldBindJSON(&in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).Reconcile(c.Request.Context(), in)
	if err != nil {
		problem(c, err)
		return
	}
	out.Receipt = nil
	c.JSON(200, out)
}

// configuration 读取模型、路由与脱敏账号池.
// @Summary 读取模型、路由与脱敏账号池
// @ID readAiConfiguration
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Success 200 {object} object
// @Router /api/ai/admin/configuration [get]
func (h *Handler) configuration(c *gin.Context) {
	out, err := h.store(identityhttp.Principal(c)).Configuration(c.Request.Context())
	if err != nil {
		problem(c, err)
		return
	}
	out["media_drivers"] = provider.MediaDriverOptions()
	c.JSON(200, out)
}

// arkVideoEstimate 按方舟公开规则估算视频费用.
// @Summary 按方舟公开规则估算视频费用
// @ID estimateArkVideo
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body domain.ArkVideoEstimateInput true "方舟模型与输出规格"
// @Success 200 {object} domain.ArkVideoEstimate
// @Router /api/ai/admin/ark-video-estimate [post]
func (h *Handler) arkVideoEstimate(c *gin.Context) {
	var in domain.ArkVideoEstimateInput
	if err := bindOnboarding(c, 4096, &in); err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).EstimateArkVideo(c.Request.Context(), in)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// budget 设置项目积分上限.
// @Summary 设置项目积分上限
// @ID setAiProjectBudget
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body object true "合同或协议原始 JSON；仅支持明确公布的字段"
// @Success 204
// @Router /api/ai/admin/budgets [put]
func (h *Handler) budget(c *gin.Context) {
	var in struct {
		Scope   uuid.UUID `json:"scope_id"`
		Project uuid.UUID `json:"project_id"`
		Credits int64     `json:"credits"`
	}
	if c.ShouldBindJSON(&in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err := h.store(identityhttp.Principal(c)).SetBudget(c.Request.Context(), in.Scope, in.Project, in.Credits); err != nil {
		problem(c, err)
		return
	}
	c.Status(204)
}

// credential 调整账号可用状态 (legacy; superseded by internal/gateway/ingress).
func (h *Handler) credential(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	var in struct {
		State string `json:"state"`
	}
	if err != nil || c.ShouldBindJSON(&in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err = h.store(identityhttp.Principal(c)).CredentialState(c.Request.Context(), id, in.State); err != nil {
		problem(c, err)
		return
	}
	c.Status(204)
}

// requestLog 查看最近的网关请求 (legacy; superseded by internal/gateway/ingress).
func (h *Handler) requestLog(c *gin.Context) {
	var id uuid.UUID
	if raw := c.Query("id"); raw != "" {
		parsed, err := uuid.Parse(raw)
		if err != nil || parsed == uuid.Nil {
			problem(c, domain.ErrInvalid)
			return
		}
		id = parsed
	}
	rows, err := h.store(identityhttp.Principal(c)).RequestLog(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, rows)
}
