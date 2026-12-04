package app

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"

	"github.com/gin-gonic/gin"
	redisclient "github.com/redis/go-redis/v9"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gwredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func registerAIGateway(api, session *gin.RouterGroup, database *gorm.DB, cfg config.Config, redisClients ...*redisclient.Client) (*aigateway.Runtime, error) {
	runtime, err := aigateway.New(database, cfg)
	if err != nil {
		return nil, err
	}
	if len(redisClients) > 0 && redisClients[0] != nil {
		runtime.HeatmapCache = gwredis.NewHeatmapCache(redisClients[0])
	}
	macKey, err := hex.DecodeString(cfg.CredentialRequestMACKey)
	if cfg.CredentialRequestMACKey != "" && (err != nil || len(macKey) != sha256.Size) {
		return nil, errors.New("GLOWLOOM_CREDENTIAL_REQUEST_MAC_KEY must be 32 hexadecimal-encoded bytes")
	}
	// New accounts use the submitted key. Rechecks open only the selected account credential.
	checker := provider.New(runtime.Keys, nil)
	gatewayhttp.New(database, aigateway.Authority, runtime.Provider, runtime.Sealer, gatewayhttp.KeyVerification{
		Discover: checker.DiscoverAccountModels,
		Stored:   checker.DiscoverStoredModels, MACKey: macKey,
	}).WithHeatmapCache(runtime.HeatmapCache).Register(api, session)
	return runtime, nil
}
