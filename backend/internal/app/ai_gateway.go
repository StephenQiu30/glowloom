package app

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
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
	gwcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	gwingress "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/ingress"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func registerAIGateway(api, session *gin.RouterGroup, database *gorm.DB, cfg config.Config, redisClients ...*redisclient.Client) (*aigateway.Runtime, error) {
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

	// Build single-responsibility unified AI Gateway (BeefTV-aligned config + OpenRouter-style ingress).
	fallbackSeed := cfg.CredentialRequestMACKey
	if fallbackSeed == "" {
		fallbackSeed = cfg.IdentityKey
	}
	if fallbackSeed == "" && cfg.Env == "local" {
		fallbackSeed = "glowloom-local-dev-gateway-key-0000"
	}
	keyring, err := gwcrypto.NewKeyring(cfg.GatewayMasterKeys, fallbackSeed)
	if err != nil {
		return nil, fmt.Errorf("configure unified gateway keyring: %w", err)
	}
	gwStore := gwcatalog.NewStore(database, keyring).WithPublishedChat(aigateway.PublishedChatReader(database))
	gwRouter := gwcatalog.NewRouter(rdb)
	allowPrivate := cfg.GatewayAllowPrivateNetwork || cfg.Env == "local"
	gwService := gwingress.NewService(gwStore, gwRouter, allowPrivate)

	gwHTTP := &gwingress.HTTPHandler{
		Service:       gwService,
		InternalToken: cfg.AgentBusinessToken,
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
	checker := provider.New(runtime.Keys, nil)
	if runtime.AgentGateway != nil {
		if provider, ok := runtime.Provider.(*aigateway.AgentGatewayProvider); ok {
			provider.WithChannelKeys(gwStore)
		} else {
			runtime.Provider = aigateway.NewAgentGatewayProvider(runtime.AgentGateway, runtime.Keys, nil).WithChannelKeys(gwStore)
		}
	}
	execution := gatewayhttp.New(database, aigateway.Authority, runtime.Provider, runtime.Sealer, gatewayhttp.KeyVerification{
		Discover: checker.DiscoverAccountModels,
		Stored:   checker.DiscoverStoredModels, MACKey: macKey,
	}).WithHeatmapCache(runtime.HeatmapCache)
	execution.RegisterText(api)
	execution.RegisterWalletAndBilling(session)

	return runtime, nil
}
