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

// ChatQuote is the scoped SDK view. It does not expose account balances,
// internal routing, procurement rates or credentials.
type ChatQuote struct {
	OperationID     uuid.UUID `json:"operation_id"`
	ReleaseID       uuid.UUID `json:"release_id"`
	MaxCredits      int64     `json:"max_credits"`
	EstimatedMicros int64     `json:"estimated_cny_micros"`
	InputBound      int64     `json:"input_token_bound"`
	OutputLimit     int64     `json:"output_token_limit"`
	Expires         time.Time `json:"expires_at"`
}

// quoteChat previews the maximum hold without granting permission to dispatch.
// @Summary 预估文本请求的冻结上限
// @ID quoteAiChatCompletion
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body object true "Chat Completions 请求"
// @Success 200 {object} ChatQuote
// @Router /api/ai/chat/completions/quote [post]
func (h *Handler) quoteChat(c *gin.Context) { h.native("chat", true)(c) }

// publishTextRelease activates an already reviewed channel, mode and prices.
// @Summary 启用已核验的文本模型版本
// @ID publishAiTextRelease
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.ModelPublication true "已审核的规格与价格引用"
// @Success 200 {object} map[string]string
// @Router /api/ai/admin/text-releases [post]
func (h *Handler) publishTextRelease(c *gin.Context) {
	h.publishRelease(c, true)
}

// publishModelRelease accepts the same immutable review references for each installed driver.
// @Summary 启用已核验的模型版本
// @ID publishAiModelRelease
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.ModelPublication true "已审核的规格与价格引用"
// @Success 200 {object} map[string]string
// @Router /api/ai/admin/model-releases [post]
func (h *Handler) publishModelRelease(c *gin.Context) {
	h.publishRelease(c, false)
}

func (h *Handler) publishRelease(c *gin.Context, textOnly bool) {
	var cmd pg.ModelPublication
	if bindOnboarding(c, 4096, &cmd) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	store := h.store(identityhttp.Principal(c))
	publish := store.PublishModelRelease
	if textOnly {
		publish = store.PublishTextRelease
	}
	id, err := publish(c.Request.Context(), cmd)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"release_id": id})
}

// @Summary 试算直连文本采购价和销售积分
// @ID previewDirectText
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.DirectReview true "试算"
// @Success 200 {object} pg.DirectPreview
// @Router /api/ai/admin/text-releases/preview [post]
func (h *Handler) previewDirect(c *gin.Context) {
	var in pg.DirectReview
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).PreviewDirect(c.Request.Context(), in, h.keyCheck.MACKey)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 核对直连账号并发布文本价格
// @ID confirmDirectText
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.DirectConfirmation true "确认"
// @Success 200 {object} map[string]string
// @Router /api/ai/admin/text-releases/confirm [post]
func (h *Handler) confirmDirect(c *gin.Context) {
	h.confirmRoute(c, false)
}

// @Summary 核对方舟账号目录并发布图像或视频计价
// @ID confirmMediaRoute
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.DirectConfirmation true "确认"
// @Success 200 {object} map[string]string
// @Router /api/ai/admin/media-releases/confirm [post]
func (h *Handler) confirmMediaRoute(c *gin.Context) { h.confirmRoute(c, true) }

func (h *Handler) confirmRoute(c *gin.Context, media bool) {
	var in pg.DirectConfirmation
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	store := h.store(identityhttp.Principal(c))
	confirm := store.ConfirmDirect
	if media {
		confirm = store.ConfirmMediaRoute
	}
	id, err := confirm(c.Request.Context(), in, h.keyCheck.MACKey, h.keyCheck.Channel)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, gin.H{"release_id": id})
}

// @Summary 试算方舟图像或视频采购价和销售积分
// @ID previewMediaRoute
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.DirectReview true "试算"
// @Success 200 {object} pg.MediaRoutePreview
// @Router /api/ai/admin/media-releases/preview [post]
func (h *Handler) previewMediaRoute(c *gin.Context) {
	var in pg.DirectReview
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).PreviewMediaRoute(c.Request.Context(), in, h.keyCheck.MACKey)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, out)
}

// @Summary 为未收录模型录入官方或协议计费目录
// @ID registerCatalogTariff
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.RegisterCatalogTariffInput true "自定义模型计费目录"
// @Success 200 {object} pg.RegisterCatalogTariffResult
// @Router /api/ai/admin/catalog-tariffs [post]
func (h *Handler) registerCatalogTariff(c *gin.Context) {
	var in pg.RegisterCatalogTariffInput
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).RegisterCatalogTariff(c.Request.Context(), in)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
