// Package http exposes native SDK protocols and the rebuilt AI management boundary.
package http

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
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
	capacity        *ConsumerCapacity
	approvedSDK     bool
	console         GatewayConsole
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
	store := pg.New(h.db, a, h.auth).WithPlanner(h.provider).WithHeatmapInvalidator(h.heatmapCache)
	if h.approvedSDK {
		return store.WithApprovedSDK()
	}
	return store
}

// RegisterWalletAndBilling mounts session-authorized grants, billing,
// reconciliation and publication. Native SDK calls use RegisterText.
func (h *Handler) RegisterWalletAndBilling(session *gin.RouterGroup) {
	h.registerGatewayConsole(session.Group("/ai/admin/gateway"))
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
	session.POST("/ai/admin/catalog-tariffs", h.registerCatalogTariff)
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
