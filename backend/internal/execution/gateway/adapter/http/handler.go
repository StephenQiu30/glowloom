// Package http exposes native SDK protocols and the rebuilt AI management boundary.
package http

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gwredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Sealer is a public-key-only write dependency; no HTTP response exposes a provider secret.
type Sealer interface {
	Seal(uuid.UUID, uuid.UUID, json.RawMessage) ([]byte, error)
	KeyID() string
}

// Handler exposes native protocol ingress and administrative configuration.
type Handler struct {
	db              *gorm.DB
	auth            pg.Authority
	provider        application.Provider
	sealer          Sealer
	keyCheck        KeyVerification
	heatmapCache    *gwredis.HeatmapCache
	correctionProof pg.CorrectionProof
}

// KeyVerification supplies read-only upstream access and the secret used to fingerprint credentials.
type KeyVerification struct {
	Discover func(context.Context, domain.Route, string) ([]string, error)
	Stored   func(context.Context, domain.Route) ([]string, error)
	Channel  func(context.Context, domain.Route) ([]string, error)
	MACKey   []byte
}

// New binds transport, authority and credential encryption to the gateway.
func New(db *gorm.DB, auth pg.Authority, transport application.Provider, sealer Sealer, keyCheck ...KeyVerification) *Handler {
	h := &Handler{db: db, auth: auth, provider: transport, sealer: sealer}
	if len(keyCheck) > 0 {
		h.keyCheck = keyCheck[0]
	}
	return h
}

// WithHeatmapCache enables Redis caching and invalidation for credit activity heatmaps.
func (h *Handler) WithHeatmapCache(cache *gwredis.HeatmapCache) *Handler {
	if h != nil {
		h.heatmapCache = cache
	}
	return h
}

func (h *Handler) store(a identity.Principal) *pg.Store {
	return pg.New(h.db, a, h.auth).WithPlanner(h.provider).WithHeatmapInvalidator(h.heatmapCache)
}

// RegisterWalletAndBilling mounts session-authorized grants, billing,
// reconciliation and publication. Native SDK calls use RegisterText.
func (h *Handler) RegisterWalletAndBilling(session *gin.RouterGroup) {
	session.POST("/ai/grants", h.grant)
	session.DELETE("/ai/grants/:id", h.revokeGrant)
	session.GET("/ai/wallet", h.wallet)
	session.GET("/ai/bills", h.bills)
	session.GET("/ai/requests/:id", h.read)
	session.GET("/ai/admin/configuration", h.configuration)
	session.POST("/ai/admin/ark-video-estimate", h.arkVideoEstimate)
	session.PUT("/ai/admin/budgets", h.budget)
	session.GET("/ai/admin/credits/recipients", h.creditRecipients)
	session.GET("/ai/admin/credits/flow", h.creditFlow)
	session.GET("/ai/admin/credits/settlements/:id", h.creditSettlement)
	session.POST("/ai/admin/credits/settlements/:id/correction", h.correctSettlement)
	session.GET("/ai/admin/credits/accounts", h.creditAccounts)
	session.GET("/ai/admin/credits/accounts/movements", h.creditAccountMovements)
	session.GET("/ai/admin/credits/heatmap", h.creditHeatmap)
	session.GET("/ai/admin/credits/movements", h.creditMovements)
	session.GET("/ai/admin/credits/orders", h.creditOrders)
	session.POST("/ai/admin/credits/preview", h.previewCreditGrant)
	session.POST("/ai/admin/credits/issue", h.credits)
	session.POST("/ai/admin/credits/:id/issue", h.issuePendingCredits)
	session.POST("/ai/admin/credits/:id/withdraw", h.withdrawCredits)
	session.POST("/ai/admin/reconciliations", h.reconcile)
	session.POST("/ai/admin/text-releases", h.publishTextRelease)
	session.POST("/ai/admin/text-releases/preview", h.previewDirect)
	session.POST("/ai/admin/text-releases/confirm", h.confirmDirect)
	session.POST("/ai/admin/media-releases/preview", h.previewMediaRoute)
	session.POST("/ai/admin/media-releases/confirm", h.confirmMediaRoute)
	session.POST("/ai/admin/model-releases", h.publishModelRelease)
}

// RegisterText installs the only SDK text endpoints, guarded by a scoped grant.
func (h *Handler) RegisterText(api *gin.RouterGroup) {
	sdk := api.Group("/ai", h.integration)
	sdk.GET("/models", h.models)
	sdk.POST("/chat/completions", h.chat)
	sdk.POST("/responses", h.responses)
	sdk.POST("/messages", h.messages)
	sdk.POST("/chat/completions/quote", h.quoteChat)
}

// Register also installs the pre-existing isolated management test routes.
func (h *Handler) Register(api, session *gin.RouterGroup) {
	h.RegisterText(api)
	h.RegisterWalletAndBilling(session)
	session.GET("/ai/admin/requests", h.requestLog)
	session.POST("/ai/admin/models", h.model)
	session.POST("/ai/admin/models/:id/price/preview", h.previewModelSale)
	session.PUT("/ai/admin/models/:id/price", h.publishModelSale)
	session.POST("/ai/admin/routes", h.route)
	session.PUT("/ai/admin/routes/:id/price", h.publishRoutePurchase)
	session.POST("/ai/admin/routes/delete", h.deleteRoutes)
	session.POST("/ai/admin/supplier-accounts/:id/rotate", h.rotateSupplierAccount)
	session.POST("/ai/admin/supplier-accounts/discover", h.discoverAccount)
	session.POST("/ai/admin/supplier-accounts/onboard", h.onboardAccount)
	session.POST("/ai/admin/onboarding", h.prepareOnboarding)
	session.POST("/ai/admin/onboarding/preset", h.quickOnboarding)
	session.GET("/ai/admin/onboarding/:id", h.onboarding)
	session.POST("/ai/admin/onboarding/:id/verify", h.verifyOnboarding)
	session.POST("/ai/admin/onboarding/:id/rollback", h.rollbackOnboarding)
	session.PUT("/ai/admin/credentials/:id", h.credential)
}
func (h *Handler) integration(c *gin.Context) {
	token := strings.TrimPrefix(c.GetHeader("Authorization"), "Bearer ")
	if token == "" {
		token = c.GetHeader("X-Api-Key")
	}
	grant, err := pg.ResolveGrant(c.Request.Context(), h.db, token)
	if err != nil {
		c.Header("x-should-retry", "false")
		c.JSON(401, gin.H{"type": "error", "code": "integration_grant_invalid", "error": gin.H{"type": "authentication_error", "message": "integration_grant_invalid"}})
		c.Abort()
		return
	}
	c.Set("ai_grant", grant)
	c.Next()
}
func (h *Handler) native(protocol string, quoteOnly bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetHeader("Anthropic-Beta") != "" || c.GetHeader("OpenAI-Beta") != "" {
			problem(c, domain.ErrInvalid)
			return
		}
		grant, ok := c.MustGet("ai_grant").(pg.Integration)
		if !ok {
			problem(c, domain.ErrForbidden)
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20))
		if err != nil {
			problem(c, domain.ErrInvalid)
			return
		}
		var envelope struct {
			Model string `json:"model"`
		}
		if json.Unmarshal(raw, &envelope) != nil {
			problem(c, domain.ErrInvalid)
			return
		}
		store := h.store(grant.Actor).WithGrant(grant.ID)
		model, err := store.CallModel(c.Request.Context(), grant.Scope, grant.ID, c.GetHeader("Idempotency-Key"), "sdk", envelope.Model, protocol)
		if err != nil {
			problem(c, err)
			return
		}
		call, err := application.Prepare(model, grant.Actor.ID, grant.Scope, uuid.Nil, grant.ID, c.GetHeader("Idempotency-Key"), "sdk", raw)
		if err != nil {
			problem(c, err)
			return
		}
		call.ID = uuid.NewSHA1(grant.ID, []byte("sdk/"+call.Key))
		if quoteOnly {
			if model.Release == nil {
				problem(c, domain.ErrUnavailable)
				return
			}
			quote, err := store.Quote(c.Request.Context(), call)
			if err != nil {
				problem(c, err)
				return
			}
			if quote.Call.Model.Release == nil || quote.Call.Model.Release.ID != model.Release.ID || !quote.Expires.After(time.Now()) {
				problem(c, domain.ErrConflict)
				return
			}
			terms := quote.Call.TextQuote
			c.JSON(http.StatusOK, ChatQuote{OperationID: quote.ID, ReleaseID: model.Release.ID, MaxCredits: quote.Credits,
				EstimatedMicros: terms.EstimatedMicros, InputBound: terms.InputBound, OutputLimit: terms.OutputLimit, Expires: quote.Expires})
			return
		}
		wrote := false
		forwarded := false
		emit := func(raw json.RawMessage) error {
			var event provider.Event
			if json.Unmarshal(raw, &event) != nil {
				return domain.ErrUnknown
			}
			if !wrote {
				c.Header("Content-Type", "text/event-stream")
				c.Header("Cache-Control", "no-store")
				c.Header("X-Accel-Buffering", "no")
				c.Header("X-Glowloom-Request-Id", call.ID.String())
				wrote = true
			}
			if event.Event != "" {
				if _, err := fmt.Fprintf(c.Writer, "event: %s\n", event.Event); err != nil {
					return err
				}
			}
			if _, err := fmt.Fprintf(c.Writer, "data: %s\n\n", event.Data); err != nil {
				return err
			}
			c.Writer.Flush()
			return c.Request.Context().Err()
		}
		record, err := application.New(store, h.provider).Execute(c.Request.Context(), call, func(raw json.RawMessage) error {
			// The terminal marker is proof of settlement. It is replayed below
			// only after the receipt and wallet transaction have committed.
			if provider.Terminal(raw) {
				return nil
			}
			forwarded = true
			return emit(raw)
		})
		if err != nil {
			if wrote {
				_ = emit(json.RawMessage(`{"event":"error","data":"{\"type\":\"error\",\"error\":{\"type\":\"ai_result_unknown\",\"message\":\"query the original request\"}}"}`))
			} else {
				if record.ID != uuid.Nil {
					c.Header("X-Glowloom-Request-Id", record.ID.String())
				}
				problem(c, err)
			}
			return
		}
		call.ID = record.ID
		if !wrote && record.ID != uuid.Nil {
			c.Header("X-Glowloom-Request-Id", record.ID.String())
		}
		// Manual reconciliation can resolve the money without recovering
		// the original completion. Never return a synthetic SDK success.
		if record.State != "settled" || record.Receipt == nil || model.Release != nil && record.Receipt.AgentDispatchID == "" {
			if wrote {
				_ = emit(json.RawMessage(`{"event":"error","data":"{\"type\":\"error\",\"error\":{\"type\":\"ai_result_unknown\",\"message\":\"query the original request\"}}"}`))
			} else {
				problem(c, domain.ErrUnknown)
			}
			return
		}
		if call.Stream {
			for _, frame := range record.Receipt.Events {
				if !forwarded || provider.Terminal(frame) {
					if err := emit(frame); err != nil {
						return
					}
				}
			}
			return
		}
		c.Data(http.StatusOK, "application/json", record.Receipt.Body)
	}
}
func scope(c *gin.Context) (uuid.UUID, error) {
	id, err := uuid.Parse(c.GetHeader("X-Creation-Scope"))
	if err != nil {
		id = identityhttp.Principal(c).ScopeID
		err = nil
	}
	if err != nil || id == uuid.Nil {
		return id, domain.ErrInvalid
	}
	return id, nil
}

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
func problem(c *gin.Context, err error) {
	c.Header("x-should-retry", "false")
	status, kind := 500, "ai_internal"
	switch {
	case errors.Is(err, domain.ErrInvalid):
		status, kind = 400, "invalid_request_error"
	case errors.Is(err, domain.ErrModelGrantPending):
		status, kind = 422, "model_grant_pending"
	case errors.Is(err, domain.ErrProviderKeyRejected):
		status, kind = 422, "provider_key_rejected"
	case errors.Is(err, domain.ErrProviderKeyScope):
		status, kind = 422, "provider_key_scope"
	case errors.Is(err, domain.ErrProviderKeyCheckUnsupported):
		status, kind = 422, "provider_key_check_unsupported"
	case errors.Is(err, domain.ErrTrialConfirmationRequired):
		status, kind = 422, "trial_confirmation_required"
	case errors.Is(err, domain.ErrForbidden):
		status, kind = 403, "permission_error"
	case errors.Is(err, domain.ErrConflict):
		status, kind = 409, "idempotency_conflict"
	case errors.Is(err, domain.ErrFunds):
		status, kind = 402, "insufficient_credits"
	case errors.Is(err, domain.ErrSettlementMissing):
		status, kind = 404, "credit_settlement_missing"
	case errors.Is(err, domain.ErrCorrectionConflict):
		status, kind = 409, "credit_correction_conflict"
	case errors.Is(err, identity.ErrReauthenticationRequired):
		status, kind = 403, "reauthentication_required"
	case errors.Is(err, domain.ErrMemberPaused):
		status, kind = 402, "member_spending_paused"
	case errors.Is(err, domain.ErrMemberLimit):
		status, kind = 402, "member_limit_exceeded"
	case errors.Is(err, domain.ErrBudget):
		status, kind = 402, "budget_exceeded"
	case errors.Is(err, domain.ErrUnavailable):
		status, kind = 503, "model_unavailable"
	case errors.Is(err, domain.ErrUnknown):
		status, kind = 409, "ai_result_unknown"
	}
	c.JSON(status, gin.H{"type": "error", "error": gin.H{"type": kind, "message": kind}})
}

// models godoc
// @Summary 列出统一网关已启用的可用模型
// @Tags ai-gateway
// @ID listAiIntegrationModels
// @Produce json
// @Success 200 {object} map[string]any
// @Router /api/ai/models [get]
func (h *Handler) models(c *gin.Context) {
	grant := c.MustGet("ai_grant").(pg.Integration)
	models, err := h.store(grant.Actor).WithGrant(grant.ID).GrantModels(c.Request.Context(), grant.Scope)
	if err != nil {
		problem(c, err)
		return
	}
	rows := []gin.H{}
	for _, m := range models {
		row := gin.H{"id": m.Name, "object": "model", "created": 0, "owned_by": "glowloom", "protocol": m.Protocol, "tools": m.Tools, "stream": m.Stream}
		if m.Release != nil {
			prices, offPeak, err := m.Price.TextBandsCNY()
			if err != nil {
				problem(c, err)
				return
			}
			row["sale_cny_per_million"] = prices
			if offPeak != nil {
				row["off_peak_sale_cny_per_million"] = offPeak
				row["schedule"] = m.Price.TextTariff.Schedule
			}
			row["context_window"] = m.Release.ContextTokens
			row["limits"] = m.Release.Limits
			row["input_modalities"] = []string{"text"}
			row["output_modalities"] = []string{"text"}
			row["max_input_tokens"] = m.MaxInput
			row["max_output_tokens"] = m.MaxOutput
		}
		rows = append(rows, row)
	}
	c.JSON(200, gin.H{"object": "list", "data": rows})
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

// chat godoc
// @Summary OpenAI Chat 兼容统一对话接口
// @Tags ai-gateway
// @ID createAiChatCompletion
// @Accept json
// @Produce json
// @Param body body object true "Chat Completions 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/chat/completions [post]
func (h *Handler) chat(c *gin.Context) { h.native("chat", false)(c) }

// responses godoc
// @Summary OpenAI Responses 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiResponse
// @Accept json
// @Produce json
// @Param body body object true "Responses 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/responses [post]
func (h *Handler) responses(c *gin.Context) { h.native("responses", false)(c) }

// messages godoc
// @Summary Anthropic Messages 兼容统一推理接口
// @Tags ai-gateway
// @ID createAiMessage
// @Accept json
// @Produce json
// @Param body body object true "Messages 请求"
// @Success 200 {object} map[string]any
// @Router /api/ai/messages [post]
func (h *Handler) messages(c *gin.Context) { h.native("messages", false)(c) }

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
