package http

import (
	"context"
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// ProductStore defines project-scoped brief operations for the public API.
type ProductStore interface {
	List(context.Context, identity.Principal, uuid.UUID) ([]application.ProductBrief, error)
	Create(context.Context, identity.Principal, uuid.UUID, application.ProductBriefInput) (application.ProductBrief, error)
	Share(context.Context, identity.Principal, uuid.UUID, uuid.UUID, application.ProductShare) (application.ProductPlacement, error)
	Placements(context.Context, identity.Principal, uuid.UUID, uuid.UUID) ([]application.ProductPlacement, error)
	Withdraw(context.Context, identity.Principal, uuid.UUID, uuid.UUID, uuid.UUID) error
}

type productHandler struct{ store ProductStore }

// RegisterProducts binds the brief, placement and withdrawal endpoints.
func RegisterProducts(g *gin.RouterGroup, store ProductStore) {
	h := productHandler{store}
	g.GET("/projects/:pid/product-briefs", h.list)
	g.POST("/projects/:pid/product-briefs", h.create)
	g.POST("/projects/:pid/product-briefs/:bid/placements", h.share)
	g.GET("/projects/:pid/product-briefs/:bid/placements", h.placements)
	g.POST("/projects/:pid/product-briefs/:bid/placements/:placement/withdraw", h.withdraw)
}

func writeProductError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, application.ErrBriefInvalid):
		httpapi.WriteProblem(c, 422, "invalid_product_brief", nil)
	case errors.Is(err, application.ErrBriefUnavailable):
		httpapi.WriteProblem(c, 404, "not_found", nil)
	case errors.Is(err, application.ErrBriefConflict):
		httpapi.WriteProblem(c, 409, "product_placement_conflict", nil)
	default:
		writeError(c, err)
	}
}

// @Summary 查看项目可用商品版本
// @Tags productBrief
// @ID listProductBriefs
// @Produce json
// @Param pid path string true "项目 UUID"
// @Success 200 {array} application.ProductBrief
// @Failure 404 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Router /api/projects/{pid}/product-briefs [get]
func (h productHandler) list(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}

	out, err := h.store.List(c.Request.Context(), identityhttp.Principal(c), pid)
	if err != nil {
		writeProductError(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 保存已核准的商品版本
// @Tags productBrief
// @ID createProductBrief
// @Produce json
// @Param pid path string true "项目 UUID"
// @Accept json
// @Param input body application.ProductBriefInput true "核准信息"
// @Success 200 {object} application.ProductBrief
// @Failure 404 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Router /api/projects/{pid}/product-briefs [post]
func (h productHandler) create(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	var in application.ProductBriefInput
	if !httpapi.DecodeLimit(c, &in, 16<<10) {
		return
	}
	out, err := h.store.Create(c.Request.Context(), identityhttp.Principal(c), pid, in)
	if err != nil {
		writeProductError(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 授权另一项目使用商品版本
// @Tags productBrief
// @ID shareProductBrief
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param bid path string true "商品版本 UUID"
// @Accept json
// @Param input body application.ProductShare true "核准信息"
// @Success 200 {object} application.ProductPlacement
// @Failure 404 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Router /api/projects/{pid}/product-briefs/{bid}/placements [post]
func (h productHandler) share(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	bid, ok := httpapi.PathUUID(c, "bid")
	if !ok {
		return
	}
	var in application.ProductShare
	if !httpapi.DecodeLimit(c, &in, 16<<10) {
		return
	}
	out, err := h.store.Share(c.Request.Context(), identityhttp.Principal(c), pid, bid, in)
	if err != nil {
		writeProductError(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 查看商品版本已授权项目
// @Tags productBrief
// @ID listProductPlacements
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param bid path string true "商品版本 UUID"
// @Success 200 {array} application.ProductPlacement
// @Failure 404 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Router /api/projects/{pid}/product-briefs/{bid}/placements [get]
func (h productHandler) placements(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	bid, ok := httpapi.PathUUID(c, "bid")
	if !ok {
		return
	}

	out, err := h.store.Placements(c.Request.Context(), identityhttp.Principal(c), pid, bid)
	if err != nil {
		writeProductError(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 撤回指定项目或整个商品版本
// @Tags productBrief
// @ID withdrawProductBrief
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param bid path string true "商品版本 UUID"
// @Param placement path string true "授权 UUID"
// @Success 204
// @Failure 404 {object} httpapi.Problem
// @Failure 409 {object} httpapi.Problem
// @Failure 422 {object} httpapi.Problem
// @Router /api/projects/{pid}/product-briefs/{bid}/placements/{placement}/withdraw [post]
func (h productHandler) withdraw(c *gin.Context) {
	pid, ok := httpapi.PathUUID(c, "pid")
	if !ok {
		return
	}
	bid, ok := httpapi.PathUUID(c, "bid")
	if !ok {
		return
	}
	placement, ok := httpapi.PathUUID(c, "placement")
	if !ok {
		return
	}

	err := h.store.Withdraw(c.Request.Context(), identityhttp.Principal(c), pid, bid, placement)
	if err != nil {
		writeProductError(c, err)
		return
	}
	c.Status(204)
}
