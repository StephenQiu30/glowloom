package http

import (
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

// grant 签发限定模型和预算的调用凭据.
// @Summary 签发限定模型和预算的调用凭据
// @ID issueAiIntegrationGrant
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body object true "合同或协议原始 JSON；仅支持明确公布的字段"
// @Success 201
// @Router /api/ai/grants [post]
func (h *Handler) grant(c *gin.Context) {
	id, err := scope(c)
	if err != nil {
		problem(c, err)
		return
	}
	var in struct {
		Models  []uuid.UUID `json:"models"`
		Budget  int64       `json:"budget"`
		Seconds int         `json:"seconds"`
	}
	if c.ShouldBindJSON(&in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	token, err := h.store(identityhttp.Principal(c)).IssueGrant(c.Request.Context(), id, in.Models, in.Budget, in.Seconds)
	if err != nil {
		problem(c, err)
		return
	}
	issued, e := pg.ResolveGrant(c.Request.Context(), h.db, token)
	if e != nil {
		problem(c, e)
		return
	}
	c.JSON(201, gin.H{"id": issued.ID, "token": token, "expires_in": in.Seconds})
}

// revokeGrant 撤销调用凭据.
// @Summary 撤销调用凭据
// @ID revokeAiIntegrationGrant
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param id path string true "标识"
// @Param X-Scope-ID header string false "创作空间"
// @Success 204
// @Router /api/ai/grants/{id} [delete]
func (h *Handler) revokeGrant(c *gin.Context) {
	sid, err := scope(c)
	id, e := uuid.Parse(c.Param("id"))
	if err != nil || e != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err = h.store(identityhttp.Principal(c)).RevokeGrant(c.Request.Context(), sid, id); err != nil {
		problem(c, err)
		return
	}
	c.Status(204)
}

// wallet 读取统一积分余额.
// @Summary 读取统一积分余额
// @ID readAiWallet
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param X-Scope-ID header string false "创作空间"
// @Success 200 {object} object
// @Router /api/ai/wallet [get]
func (h *Handler) wallet(c *gin.Context) {
	id, err := scope(c)
	if err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).Wallet(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, out)
}

// bills 读取统一模型账单.
// @Summary 读取统一模型账单
// @ID listAiBills
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param X-Scope-ID header string false "创作空间"
// @Success 200 {object} object
// @Router /api/ai/bills [get]
func (h *Handler) bills(c *gin.Context) {
	id, err := scope(c)
	if err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).Bills(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	for i := range out {
		out[i].Receipt = nil
	}
	c.JSON(200, out)
}

// read 读取原调用和结算事实.
// @Summary 读取原调用和结算事实
// @ID readAiRequest
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param id path string true "标识"
// @Param X-Scope-ID header string false "创作空间"
// @Success 200 {object} object
// @Router /api/ai/requests/{id} [get]
func (h *Handler) read(c *gin.Context) {
	id, err := scope(c)
	rid, e := uuid.Parse(c.Param("id"))
	if err != nil || e != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).Read(c.Request.Context(), id, rid)
	if err != nil {
		problem(c, err)
		return
	}
	if out.Receipt != nil {
		out.Receipt.PurchaseMicros = 0
		out.Receipt.SupplierModel = ""
		out.Receipt.AgentDispatchID = ""
		out.Receipt.AgentAttemptID = ""
	}
	c.JSON(200, out)
}
