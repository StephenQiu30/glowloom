package http

import (
	"context"

	"github.com/gin-gonic/gin"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

type productActions interface {
	AdoptProductTake(context.Context, domain.Authority, app.ProductTakeChoice) (app.SceneTimelineShot, error)
	ChangePackaging(context.Context, domain.Authority, app.PackagingChoice) (app.SceneTimeline, error)
}

// WithProducts binds project-owned product shot actions.
func (h *PublicHandler) WithProducts(owner productActions) *PublicHandler {
	h.products = owner
	return h
}

func (h *PublicHandler) productAuthority(c *gin.Context) (domain.Authority, bool) {
	if _, ok := h.scope(c, true); !ok {
		return domain.Authority{}, false
	}
	if h.products == nil {
		send(c, nil, domain.ErrUnavailable)
		return domain.Authority{}, false
	}
	return h.authority(c)
}

// AdoptProductTake attaches a verified take to its original product shot.
// @Summary 采用商品分镜视频
// @ID adoptProductTake
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param sid path string true "会话 UUID"
// @Param rid path string true "商品分镜运行 UUID"
// @Param input body app.ProductTakeChoice true "创作者核对的镜头和版本"
// @Success 200 {object} app.SceneTimelineShot
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/scene-timeline/takes [post]
func (h *PublicHandler) AdoptProductTake(c *gin.Context) {
	var in app.ProductTakeChoice
	if !decodeConversation(c, &in) {
		return
	}
	a, ok := h.productAuthority(c)
	if !ok {
		return
	}
	out, err := h.products.AdoptProductTake(c.Request.Context(), a, in)
	send(c, out, err)
}

// ChangePackaging replaces only the middle shot reference.
// @Summary 替换商品第二镜包装
// @ID changePackaging
// @Tags Agent
// @Accept json
// @Produce json
// @Param pid path string true "项目 UUID"
// @Param sid path string true "会话 UUID"
// @Param rid path string true "商品分镜运行 UUID"
// @Param input body app.PackagingChoice true "创作者核对的镜头和版本"
// @Success 200 {object} app.SceneTimeline
// @Router /api/projects/{pid}/agent/sessions/{sid}/runs/{rid}/scene-timeline/packaging [post]
func (h *PublicHandler) ChangePackaging(c *gin.Context) {
	var in app.PackagingChoice
	if !decodeConversation(c, &in) {
		return
	}
	a, ok := h.productAuthority(c)
	if !ok {
		return
	}
	out, err := h.products.ChangePackaging(c.Request.Context(), a, in)
	send(c, out, err)
}
