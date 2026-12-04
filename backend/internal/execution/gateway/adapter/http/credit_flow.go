package http

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

func creditPeriod(c *gin.Context) (int, *uuid.UUID, error) {
	days, err := strconv.Atoi(c.DefaultQuery("days", "30"))
	if err != nil {
		return 0, nil, domain.ErrInvalid
	}
	if value, exists := c.GetQuery("scope_id"); exists {
		id, err := uuid.Parse(value)
		if err != nil || id == uuid.Nil {
			return 0, nil, domain.ErrInvalid
		}
		return days, &id, nil
	}
	return days, nil, nil
}

// @Summary 平台积分余额与流转趋势
// @ID getAdminCreditFlow
// @Tags ai-gateway
// @Produce json
// @Param days query int false "近 7、30 或 90 个北京时间自然日"
// @Param scope_id query string false "受款空间"
// @Success 200 {object} pg.CreditFlowReport
// @Router /api/ai/admin/credits/flow [get]
func (h *Handler) creditFlow(c *gin.Context) {
	days, scope, err := creditPeriod(c)
	if err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).CreditFlow(c.Request.Context(), days, scope)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 平台账务按用户查看积分账户
// @ID listAdminCreditAccounts
// @Tags ai-gateway
// @Produce json
// @Param days query int false "近 7、30 或 90 个北京时间自然日"
// @Param q query string false "用户名、邮箱或用户编号"
// @Param page query int false "页码"
// @Param limit query int false "每页数量"
// @Success 200 {object} pg.CreditAccountPage
// @Router /api/ai/admin/credits/accounts [get]
func (h *Handler) creditAccounts(c *gin.Context) {
	days, daysErr := strconv.Atoi(c.DefaultQuery("days", "30"))
	page, pageErr := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit, limitErr := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if daysErr != nil || pageErr != nil || limitErr != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).CreditAccounts(c.Request.Context(), pg.CreditAccountFilter{Search: c.Query("q"), Days: days, Page: page, Limit: limit})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 平台积分消耗年度热力图与时段热度矩阵
// @ID getAdminCreditHeatmap
// @Tags ai-gateway
// @Produce json
// @Param year query int false "自然年（北京时间），默认当年"
// @Param scope_id query string false "受款空间"
// @Success 200 {object} pg.CreditHeatmapReport
// @Router /api/ai/admin/credits/heatmap [get]
func (h *Handler) creditHeatmap(c *gin.Context) {
	year := 0
	if raw := c.Query("year"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			problem(c, domain.ErrInvalid)
			return
		}
		year = parsed
	}
	var scope *uuid.UUID
	if value, exists := c.GetQuery("scope_id"); exists && value != "" {
		id, err := uuid.Parse(value)
		if err != nil || id == uuid.Nil {
			problem(c, domain.ErrInvalid)
			return
		}
		scope = &id
	}
	store := h.store(identityhttp.Principal(c))
	if h.heatmapCache != nil {
		if err := store.AuthorizeAdmin(c.Request.Context()); err != nil {
			problem(c, err)
			return
		}
		if cached, ok, err := h.heatmapCache.GetAdminHeatmap(c.Request.Context(), year, scope); err == nil && ok {
			c.JSON(http.StatusOK, cached)
			return
		}
	}
	out, err := store.CreditHeatmap(c.Request.Context(), year, scope)
	if err != nil {
		problem(c, err)
		return
	}
	if h.heatmapCache != nil {
		_ = h.heatmapCache.PutAdminHeatmap(c.Request.Context(), year, scope, out)
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 按流转阶段查询积分流水
// @ID listAdminCreditMovements
// @Tags ai-gateway
// @Produce json
// @Param days query int false "近 7、30 或 90 个北京时间自然日"
// @Param scope_id query string false "受款空间"
// @Param kind query string false "流转阶段"
// @Param limit query int false "每页记录数"
// @Param as_of query string false "汇总截止时间，用于固定分页窗口"
// @Param cursor query string false "下一页游标"
// @Success 200 {object} pg.CreditMovementPage
// @Router /api/ai/admin/credits/movements [get]
func (h *Handler) creditMovements(c *gin.Context) {
	readCreditMovements(c, h.store(identityhttp.Principal(c)).CreditMovements)
}

// @Summary 查询指定个人账户的积分流水
// @ID listAdminCreditAccountMovements
// @Tags ai-gateway
// @Produce json
// @Param scope_id query string true "个人空间编号"
// @Param days query int false "近 7、30 或 90 个北京时间自然日"
// @Param kind query string false "流转阶段"
// @Param limit query int false "每页记录数"
// @Param as_of query string false "汇总截止时间，用于固定分页窗口"
// @Param cursor query string false "下一页游标"
// @Success 200 {object} pg.CreditMovementPage
// @Router /api/ai/admin/credits/accounts/movements [get]
func (h *Handler) creditAccountMovements(c *gin.Context) {
	readCreditMovements(c, h.store(identityhttp.Principal(c)).CreditAccountMovements)
}

func readCreditMovements(c *gin.Context, list func(context.Context, pg.MovementFilter) (pg.CreditMovementPage, error)) {
	days, scope, err := creditPeriod(c)
	limit, e := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if err != nil || e != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	var asOf time.Time
	if raw := c.Query("as_of"); raw != "" {
		asOf, err = time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			problem(c, domain.ErrInvalid)
			return
		}
	}
	out, err := list(c.Request.Context(), pg.MovementFilter{AsOf: asOf, Days: days, Scope: scope, Limit: limit, Kind: c.Query("kind"), Cursor: c.Query("cursor")})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 查询积分发放单
// @ID listAdminCreditOrders
// @Tags ai-gateway
// @Produce json
// @Param state query string false "发放单状态"
// @Param q query string false "空间、单号或业务凭据"
// @Param page query int false "页码"
// @Param limit query int false "每页数量"
// @Success 200 {object} pg.CreditOrderPage
// @Router /api/ai/admin/credits/orders [get]
func (h *Handler) creditOrders(c *gin.Context) {
	page, err := strconv.Atoi(c.DefaultQuery("page", "1"))
	limit, e := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if err != nil || e != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).CreditOrders(c.Request.Context(), c.Query("state"), c.Query("q"), page, limit)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary 核对相同发放的最近回执并准备业务凭据
// @ID previewCreditGrant
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param input body pg.CreditGrantTerms true "受款空间、积分与原因"
// @Success 200 {object} pg.CreditGrantPreview
// @Router /api/ai/admin/credits/preview [post]
func (h *Handler) previewCreditGrant(c *gin.Context) {
	var in pg.CreditGrantTerms
	if err := bindOnboarding(c, 4096, &in); err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).PreviewCreditGrant(c.Request.Context(), in)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}
