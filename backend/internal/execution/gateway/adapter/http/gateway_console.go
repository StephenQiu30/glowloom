package http

import (
	"context"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// GatewayConsole accesses technical evidence, execution limits and route preview.
type GatewayConsole interface {
	SetExecutionLimit(context.Context, contract.GatewayExecutionLimit) error
	PreviewGateway(context.Context, pg.AgentDispatchPlan, uuid.UUID) (contract.GatewayDecision, error)
	InspectGateway(context.Context, string) (contract.GatewayInspection, error)
}

// WithGatewayConsole keeps the ledger and service directory readable during an executor outage.
func (h *Handler) WithGatewayConsole(console GatewayConsole) *Handler {
	h.console = console
	return h
}

func (h *Handler) registerGatewayConsole(session, scoped *gin.RouterGroup) {
	const prefix = "/ai/admin/gateway"
	private := func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Next()
	}
	// Applications and their traffic limits belong to the selected creation
	// space. The service directory and operational data are platform-wide.
	apps := scoped.Group(prefix, private)
	apps.GET("/consumers", h.listGatewayConsumers)
	apps.POST("/consumers", h.createGatewayConsumer)
	apps.DELETE("/consumers/:id", h.revokeGatewayConsumer)
	apps.GET("/protection/:id", h.getGatewayProtection)
	apps.PUT("/protection", h.saveGatewayProtection)

	g := session.Group(prefix, private)
	g.GET("/groups", h.routingGroups)
	g.POST("/groups", h.createRoutingGroup)
	g.PUT("/groups", h.updateRoutingGroup)
	g.GET("/services", h.gatewayServices)
	g.GET("/services/:id", h.gatewayDirectory)
	g.POST("/members/review", h.reviewGatewayMember)
	g.POST("/policies/preview", h.previewGatewayPolicy)
	g.PUT("/policies", h.saveGatewayPolicy)
	g.GET("/traffic", h.gatewayTraffic)
	g.GET("/diagnostics", h.gatewayDiagnostics)
	g.PUT("/execution-limit", h.setExecutionLimit)
}

func consoleResult(c *gin.Context, result any, err error) {
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(200, result)
}

// @Summary 列出模型服务、路由和调用授权数量
// @ID listGatewayServices
// @Tags ai-gateway
// @Produce json
// @Success 200 {array} pg.GatewayService
// @Router /api/ai/admin/gateway/services [get]
func (h *Handler) gatewayServices(c *gin.Context) {
	out, err := h.store(identityhttp.Principal(c)).GatewayServices(c.Request.Context())
	consoleResult(c, out, err)
}

// @Summary 读取服务可用成员与当前路由
// @ID getGatewayDirectory
// @Tags ai-gateway
// @Produce json
// @Param id path string true "服务 ID"
// @Success 200 {object} pg.GatewayDirectory
// @Router /api/ai/admin/gateway/services/{id} [get]
func (h *Handler) gatewayDirectory(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).GatewayDirectory(c.Request.Context(), id)
	consoleResult(c, out, err)
}

// @Summary 核验同合同的成员并记录独立采购凭据
// @ID reviewGatewayMember
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.ReviewGatewayMember true "命令"
// @Success 200 {object} pg.GatewayMemberReview
// @Router /api/ai/admin/gateway/members/review [post]
func (h *Handler) reviewGatewayMember(c *gin.Context) {
	var in pg.ReviewGatewayMember
	if bindOnboarding(c, 4096, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).ReviewMember(c.Request.Context(), in, h.keyCheck.MACKey, h.keyCheck.Channel)
	consoleResult(c, out, err)
}

// @Summary 按当前容量预演路由，仅读取并返回候选顺序
// @ID previewGatewayPolicy
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.GatewaySettings true "命令"
// @Success 200 {object} contract.GatewayDecision
// @Router /api/ai/admin/gateway/policies/preview [post]
func (h *Handler) previewGatewayPolicy(c *gin.Context) {
	var cmd pg.GatewaySettings
	if bindOnboarding(c, 16384, &cmd) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	ctx := c.Request.Context()
	plan, err := h.store(identityhttp.Principal(c)).PreviewGatewayPolicy(ctx, cmd)
	if err != nil {
		problem(c, err)
		return
	}
	if h.console == nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	out, err := h.console.PreviewGateway(ctx, plan, cmd.ModelID)
	if err != nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	c.JSON(200, out)
}

// @Summary 保存当前服务的路由和号池设置
// @ID saveGatewayPolicy
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.GatewaySettings true "命令"
// @Success 200 {object} pg.GatewayPolicy
// @Router /api/ai/admin/gateway/policies [put]
func (h *Handler) saveGatewayPolicy(c *gin.Context) {
	var cmd pg.GatewaySettings
	if bindOnboarding(c, 16384, &cmd) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).SaveGatewayPolicy(c.Request.Context(), cmd)
	consoleResult(c, out, err)
}

func trafficFilter(c *gin.Context) (pg.GatewayTrafficFilter, error) {
	var f pg.GatewayTrafficFilter
	query := c.Request.URL.Query()
	for k, values := range query {
		if len(values) != 1 || values[0] == "" {
			return f, domain.ErrInvalid
		}
		v := values[0]
		switch k {
		case "window":
			f.Window = v
		case "model":
			f.Model = v
		case "state":
			f.State = v
		case "origin":
			f.Origin = v
		case "limit":
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 100 {
				return f, domain.ErrInvalid
			}
			f.Limit = n
		case "since", "until", "before":
			tm, err := time.Parse(time.RFC3339Nano, v)
			if err != nil || tm.IsZero() {
				return f, domain.ErrInvalid
			}
			*map[string]*time.Time{"since": &f.Since, "until": &f.Until, "before": &f.Before}[k] = tm
		default:
			field := map[string]*uuid.UUID{"request_id": &f.RequestID, "channel_id": &f.ChannelID, "actor_id": &f.ActorID, "scope_id": &f.ScopeID, "project_id": &f.ProjectID, "run_id": &f.RunID, "grant_id": &f.GrantID, "before_id": &f.BeforeID}[k]
			id, err := uuid.Parse(v)
			if field == nil || err != nil || id == uuid.Nil {
				return f, domain.ErrInvalid
			}
			*field = id
		}
	}
	return f, nil
}

// @Summary 按调用方、时间与实际出口查询请求及各次尝试
// @ID listGatewayTraffic
// @Param window query string false "5m / 1h / 24h / range（按创建时间统计整个窗口）"
// @Tags ai-gateway
// @Produce json
// @Param request_id query string false "request_id"
// @Param channel_id query string false "channel_id"
// @Param actor_id query string false "actor_id"
// @Param scope_id query string false "scope_id"
// @Param project_id query string false "project_id"
// @Param run_id query string false "run_id"
// @Param grant_id query string false "grant_id"
// @Param model query string false "model"
// @Param origin query string false "origin"
// @Param state query string false "state"
// @Param since query string false "since"
// @Param until query string false "until"
// @Param before query string false "before"
// @Param before_id query string false "before_id"
// @Param limit query int false "limit"
// @Success 200 {object} pg.GatewayTrafficPage
// @Router /api/ai/admin/gateway/traffic [get]
func (h *Handler) gatewayTraffic(c *gin.Context) {
	f, err := trafficFilter(c)
	if err != nil {
		problem(c, err)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).GatewayTraffic(c.Request.Context(), f)
	consoleResult(c, out, err)
}

// @Summary 查询网关实例近期入站、调度与熔断状态
// @ID inspectGateway
// @Tags ai-gateway
// @Produce json
// @Param request_id query string false "request_id"
// @Success 200 {object} contract.GatewayInspection
// @Router /api/ai/admin/gateway/diagnostics [get]
func (h *Handler) gatewayDiagnostics(c *gin.Context) {
	ctx := c.Request.Context()
	if err := h.store(identityhttp.Principal(c)).GatewayConsoleAccess(ctx); err != nil {
		problem(c, err)
		return
	}
	if h.console == nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	var selected string
	if values := c.Request.URL.Query(); len(values) > 0 {
		id, err := uuid.Parse(values.Get("request_id"))
		if len(values) != 1 || len(values["request_id"]) != 1 || err != nil || id == uuid.Nil {
			problem(c, domain.ErrInvalid)
			return
		}
		selected = id.String()
	}
	out, err := h.console.InspectGateway(ctx, selected)
	if err != nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	c.JSON(200, out)
}

// @Summary 设置每个执行分组的每分钟请求上限
// @ID setGatewayExecutionLimit
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body contract.GatewayExecutionLimit true "每分钟请求数"
// @Success 200 {object} contract.GatewayExecutionLimit
// @Router /api/ai/admin/gateway/execution-limit [put]
func (h *Handler) setExecutionLimit(c *gin.Context) {
	ctx := c.Request.Context()
	if err := h.store(identityhttp.Principal(c)).GatewayConsoleAccess(ctx); err != nil {
		problem(c, err)
		return
	}
	var cmd contract.GatewayExecutionLimit
	if bindOnboarding(c, 4096, &cmd) != nil || cmd.RPM < 1 || cmd.RPM > 1000000 {
		problem(c, domain.ErrInvalid)
		return
	}
	if h.console == nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	consoleResult(c, cmd, h.console.SetExecutionLimit(ctx, cmd))
}

// @Summary 查询对话路由组
// @ID listRoutingGroups
// @Tags ai-gateway
// @Produce json
// @Success 200 {array} pg.RoutingGroup
// @Router /api/ai/admin/gateway/groups [get]
func (h *Handler) routingGroups(c *gin.Context) {
	out, err := h.store(identityhttp.Principal(c)).RoutingGroups(c.Request.Context())
	consoleResult(c, out, err)
}

// @Summary 创建路由组
// @ID createRoutingGroup
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.RoutingGroup true "路由组"
// @Success 200 {object} pg.RoutingGroup
// @Router /api/ai/admin/gateway/groups [post]
func (h *Handler) createRoutingGroup(c *gin.Context) { h.writeGroup(c, true) }

// @Summary 修改路由组
// @ID updateRoutingGroup
// @Tags ai-gateway
// @Accept json
// @Produce json
// @Param body body pg.RoutingGroup true "路由组"
// @Success 200 {object} pg.RoutingGroup
// @Router /api/ai/admin/gateway/groups [put]
func (h *Handler) updateRoutingGroup(c *gin.Context) { h.writeGroup(c, false) }

func (h *Handler) writeGroup(c *gin.Context, create bool) {
	var cmd pg.RoutingGroup
	if bindOnboarding(c, 16384, &cmd) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).SaveRoutingGroup(c.Request.Context(), cmd, create)
	consoleResult(c, out, err)
}
