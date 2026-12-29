package http

import (
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"golang.org/x/sync/semaphore"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RegisterConsumerAccess exposes the internal authorization bridge only to
// the standalone Gateway. Its concurrency budget is separate from the
// approval callback so admitted streams cannot starve their own permits.
func (h *Handler) RegisterConsumerAccess(router *gin.Engine, token string) {
	if len(token) < 32 || !h.approvedSDK {
		return
	}
	capacity := h.consumerCapacity()
	if capacity.Total < 1 || capacity.Reserved < 0 || capacity.Reserved >= capacity.Total {
		return
	}
	inference, batch, metadata := semaphore.NewWeighted(capacity.Total), semaphore.NewWeighted(capacity.Total-capacity.Reserved), semaphore.NewWeighted(32)
	access := router.Group("/internal/agent-business/gateway/v2/consumer", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Header("x-should-retry", "false")
		if !httpapi.ServiceIdentity(c, token, "gateway-business") || len(c.Request.Header.Values("X-Glowloom-Integration")) != 1 {
			c.AbortWithStatusJSON(401, gin.H{"code": "service_identity_required"})
			return
		}
		if !metadata.TryAcquire(1) {
			c.AbortWithStatusJSON(503, gin.H{"code": "gateway_busy"})
			return
		}
		integration, err := pg.ResolveConsumer(c.Request.Context(), h.db, c.GetHeader("X-Glowloom-Integration"), h.auth)
		metadata.Release(1)
		if err != nil {
			if errors.Is(err, domain.ErrForbidden) {
				c.AbortWithStatusJSON(401, gin.H{"code": "integration_grant_invalid"})
				return
			}
			c.AbortWithStatusJSON(503, gin.H{"code": "authorization_unavailable"})
			return
		}
		// Admission metadata is never held over an SSE response. Both
		// execution permits stay held until the handler returns on EOF,
		// cancellation or an error. No waiting queue or polling loop.
		if c.Request.Method == "POST" {
			if integration.TrafficClass == "batch" {
				if !batch.TryAcquire(1) {
					c.AbortWithStatusJSON(503, gin.H{"code": "batch_capacity_exhausted"})
					return
				}
				defer batch.Release(1)
			}
			if !inference.TryAcquire(1) {
				c.AbortWithStatusJSON(503, gin.H{"code": "gateway_busy"})
				return
			}
			defer inference.Release(1)
		}
		c.Set("ai_grant", integration)
		c.Next()
	})
	access.GET("/authorize", func(c *gin.Context) {
		g := c.MustGet("ai_grant").(pg.Integration)
		c.JSON(200, gin.H{"grant_id": g.ID, "application_id": g.ApplicationID, "rpm_limit": g.RPMLimit, "traffic_class": g.TrafficClass})
	})
	access.GET("/models", h.models)
	access.POST("/chat/completions", h.chat)
}

// @Summary 查看登记应用与当前授权用量
// @ID listGatewayConsumers
// @Tags ai-gateway
// @Produce json
// @Param model_id query string false "model_id"
// @Success 200 {array} pg.GatewayConsumer
// @Router /api/ai/admin/gateway/consumers [get]
func (h *Handler) listGatewayConsumers(c *gin.Context) {
	var model uuid.UUID
	if raw, ok := c.GetQuery("model_id"); ok {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			problem(c, domain.ErrInvalid)
			return
		}
		model = id
	}
	out, err := h.store(identityhttp.Principal(c)).GatewayConsumers(c.Request.Context(), model)
	consoleResult(c, out, err)
}

// @Summary 登记调用方并一次性返回短期访问凭据
// @ID registerGatewayConsumer
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.RegisterConsumer true "命令"
// @Success 200 {object} pg.IssuedConsumer
// @Router /api/ai/admin/gateway/consumers [post]
func (h *Handler) createGatewayConsumer(c *gin.Context) {
	var in pg.RegisterConsumer
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	store := h.store(identityhttp.Principal(c))
	if !h.approvedSDK {
		if err := store.GatewayConsoleAccess(c.Request.Context()); err != nil {
			problem(c, err)
			return
		}
		problem(c, domain.ErrUnavailable)
		return
	}
	out, err := store.RegisterConsumer(c.Request.Context(), in)
	consoleResult(c, out, err)
}

// @Summary 撤销调用方凭据并保留历史回执
// @ID revokeGatewayConsumer
// @Tags ai-gateway
// @Param id path string true "调用授权号"
// @Success 204
// @Router /api/ai/admin/gateway/consumers/{id} [delete]
func (h *Handler) revokeGatewayConsumer(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err := h.store(identityhttp.Principal(c)).RevokeConsumer(c.Request.Context(), id); err != nil {
		problem(c, err)
		return
	}
	c.Status(204)
}
