package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	redisclient "github.com/redis/go-redis/v9"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pglegacy "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gwredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
	gwingress "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/ingress"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func registerAIGateway(router *gin.Engine, api, session, scoped *gin.RouterGroup, database *gorm.DB, cfg config.Config, resolveLogoURLs func(context.Context, []uuid.UUID) map[uuid.UUID]string, redisClients ...*redisclient.Client) (*aigateway.Runtime, error) {
	runtime, err := aigateway.New(database, cfg)
	if err != nil {
		return nil, err
	}
	var rdb *redisclient.Client
	if len(redisClients) > 0 && redisClients[0] != nil {
		rdb = redisClients[0]
		runtime.HeatmapCache = gwredis.NewHeatmapCache(rdb)
	}
	macKey, err := hex.DecodeString(cfg.CredentialRequestMACKey)
	if cfg.CredentialRequestMACKey != "" && (err != nil || len(macKey) != sha256.Size) {
		return nil, errors.New("GLOWLOOM_CREDENTIAL_REQUEST_MAC_KEY must be 32 hexadecimal-encoded bytes")
	}

	if runtime.Channels == nil {
		return nil, errors.New("gateway encryption key is not configured")
	}
	gwStore := runtime.Channels
	allowPrivate := cfg.GatewayAllowPrivateNetwork || cfg.Env == "local"
	// Control-plane service only; Agent/AI Gateway RouteSelectorService is the single scheduling authority.
	gwService := gwingress.NewService(gwStore, allowPrivate, runtime.AgentGateway)

	gwHTTP := &gwingress.HTTPHandler{
		Service:         gwService,
		InternalToken:   cfg.AIGatewayServiceToken,
		AgentGatewayURL: cfg.AIGatewayOrigin,
		ResolveLogoURLs: resolveLogoURLs,
		AuthorizeAdmin: func(c *gin.Context) error {
			actor := identityhttp.Principal(c)
			return database.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
				return aigateway.Authority(c.Request.Context(), tx, actor, actor.ScopeID, uuid.Nil, true)
			})
		},
		AuthorizeAPIKey: func(c *gin.Context, token string) (gwingress.CallContext, error) {
			if strings.TrimSpace(token) == "" {
				return gwingress.CallContext{}, gwmodel.ErrUnauthorized
			}
			grant, err := pglegacy.ResolveGrant(c.Request.Context(), database, token)
			if err != nil {
				return gwingress.CallContext{}, gwmodel.ErrUnauthorized
			}
			scopeID := grant.Scope
			actorID := grant.Actor.ID
			return gwingress.CallContext{
				ScopeID:        &scopeID,
				ActorID:        &actorID,
				Origin:         "sdk",
				IdempotencyKey: c.GetHeader("Idempotency-Key"),
			}, nil
		},
	}
	gwHTTP.RegisterPublic(api)
	gwHTTP.RegisterAdmin(session)

	// Retain wallet, billing, credit-grant, and reconciliation admin endpoints without conflicting with unified gateway routes.
	checker := provider.New(runtime.Keys, nil).WithReadGateway(runtime.AgentGateway)
	execution := gatewayhttp.New(database, aigateway.Authority, runtime.Provider, runtime.Sealer, gatewayhttp.KeyVerification{
		Discover: checker.DiscoverAccountModels,
		Channel:  aigateway.DiscoverDirectChannel(gwStore, gwService.Discoverer),
		Stored:   checker.DiscoverStoredModels, MACKey: macKey,
	}).WithHeatmapCache(runtime.HeatmapCache).WithCorrectionProof(aigateway.CorrectionProof).WithGatewayConsole(runtime)
	if cfg.AIGatewayBusinessToken != "" {
		execution.WithApprovedSDK().WithConsumerCapacity(cfg.AIGatewayConsumerSlots, cfg.AIGatewayInteractiveReserved).RegisterConsumerAccess(router, cfg.AIGatewayBusinessToken)
	}
	execution.RegisterText(api)
	execution.RegisterWalletAndBilling(session, scoped)

	return runtime, nil
}
