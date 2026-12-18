package http

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

type salePreviewInput struct {
	pg.SaleChange
	Usage domain.Usage `json:"usage"`
}

type salePreview struct {
	Credits int64 `json:"credits"`
}

// previewModelSale (legacy; superseded by internal/gateway/ingress).
func (h *Handler) previewModelSale(c *gin.Context) {
	var in salePreviewInput
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || bindOnboarding(c, 64<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	model, err := h.store(identityhttp.Principal(c)).ModelSale(c.Request.Context(), id, in.SaleChange, false)
	if err != nil {
		problem(c, err)
		return
	}
	now := time.Now()
	in.Usage.BillingStartedAt, in.Usage.BillingReceivedAt = now, now
	cost, err := model.Price.Cost(in.Usage)
	if err != nil {
		problem(c, err)
		return
	}
	points, err := domain.Credits(cost)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, salePreview{Credits: points})
}

// publishModelSale (legacy; superseded by internal/gateway/ingress).
func (h *Handler) publishModelSale(c *gin.Context) {
	var in pg.SaleChange
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || bindOnboarding(c, 64<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	model, err := h.store(identityhttp.Principal(c)).ModelSale(c.Request.Context(), id, in, true)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, model)
}

// publishRoutePurchase (legacy; superseded by internal/gateway/ingress).
func (h *Handler) publishRoutePurchase(c *gin.Context) {
	var in pg.SaleChange
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || bindOnboarding(c, 64<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	route, err := h.store(identityhttp.Principal(c)).PublishRoutePurchase(c.Request.Context(), id, in)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, route)
}
