package http

import (
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

// ConsumerCapacity describes local synchronous callback capacity. The Redis
// arrival limit is enforced independently by the dedicated gateway.
type ConsumerCapacity struct {
	Total    int64 `json:"total"`
	Reserved int64 `json:"reserved"`
}

// WithConsumerCapacity configures a bounded no-queue bulkhead for chat streams.
// Invalid values leave admission closed, with no unlimited fallback.
func (h *Handler) WithConsumerCapacity(total, reserved int64) *Handler {
	h.capacity = &ConsumerCapacity{Total: total, Reserved: reserved}
	return h
}
func (h *Handler) consumerCapacity() ConsumerCapacity {
	if h.capacity == nil {
		return ConsumerCapacity{Total: 128, Reserved: 16}
	}
	return *h.capacity
}

// ConsumerProtection reports only the authoritative limits supported here.
type ConsumerProtection struct {
	Impact      pg.ProtectionImpact `json:"impact"`
	Capacity    ConsumerCapacity    `json:"capacity"`
	CallerLimit int                 `json:"caller_limit"`
	Available   bool                `json:"available"`
}

func (h *Handler) protectionCeiling(c *gin.Context) int {
	if h.console == nil || !h.approvedSDK {
		return 0
	}
	data, err := h.console.InspectGateway(c.Request.Context(), "")
	if err != nil || data.Readiness == nil || !data.Readiness.Ready || !data.JournalAvailable {
		return 0
	}
	return data.Protection.CallerLimit
}

// @Summary 查看应用流量设置、影响范围和网关上限
// @ID getGatewayProtection
// @Tags ai-gateway
// @Produce json
// @Param id path string true "应用 ID"
// @Success 200 {object} ConsumerProtection
// @Router /api/ai/admin/gateway/protection/{id} [get]
func (h *Handler) getGatewayProtection(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || id == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	impact, err := h.store(identityhttp.Principal(c)).ApplicationProtection(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	ceiling := h.protectionCeiling(c)
	c.JSON(200, ConsumerProtection{Impact: impact, Capacity: h.consumerCapacity(), CallerLimit: ceiling, Available: ceiling > 0})
}

// @Summary 保存应用的请求限额与流量类别
// @ID saveGatewayProtection
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.ConfigureProtection true "命令"
// @Success 200 {object} pg.ApplicationLimits
// @Router /api/ai/admin/gateway/protection [put]
func (h *Handler) saveGatewayProtection(c *gin.Context) {
	var cmd pg.ConfigureProtection
	if bindOnboarding(c, 4096, &cmd) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	store := h.store(identityhttp.Principal(c))
	if err := store.GatewayConsoleAccess(c.Request.Context()); err != nil {
		problem(c, err)
		return
	}
	limit := h.protectionCeiling(c)
	if limit <= 0 {
		problem(c, domain.ErrUnavailable)
		return
	}
	row, err := store.SaveProtection(c.Request.Context(), cmd, limit)
	consoleResult(c, row, err)
}
