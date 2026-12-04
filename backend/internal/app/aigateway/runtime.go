// Package aigateway composes the rebuilt AI business boundary with Identity and Creation.
package aigateway

import (
	"context"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/milvus"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/credentialseal"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gwredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// Authority rechecks the live session and Creation scope in the consumer transaction.
func Authority(ctx context.Context, tx *gorm.DB, actor identity.Principal, scope, project uuid.UUID, admin bool) error {
	if admin {
		if err := identitypg.NewStore(tx).CheckPlatformSession(ctx, actor, time.Now); err != nil {
			return domain.ErrForbidden
		}
		return nil
	}
	if _, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, scope, true); err != nil {
		return domain.ErrForbidden
	}
	return projectScope(ctx, tx, scope, project)
}
func projectScope(ctx context.Context, tx *gorm.DB, scope, project uuid.UUID) error {
	if project == uuid.Nil {
		return nil
	}
	found, err := pgworkspace.LockActiveProjectForScope(ctx, tx, scope, project)
	if err != nil {
		return err
	}
	if !found {
		return domain.ErrForbidden
	}
	return nil
}

// Runtime shares only cryptography and protocol transport across new consumers.
type Runtime struct {
	Vectors evidence.VectorIndex
	Keys    provider.Keys
	// MediaArchive and VoiceMedia are optional byte-processing dependencies for isolated tests.
	MediaArchive    GatewayArchiver
	VoiceMedia      VoiceMediaPreparer
	OutputReads     GatewayObjectReads
	ResultDownloads GatewayResultDownloads
	Objects         *objectstorage.Registry
	DB              *gorm.DB
	Provider        application.Provider
	AgentGateway    *runtimeclient.GatewayClient
	Sealer          gatewayhttp.Sealer
	HeatmapCache    *gwredis.HeatmapCache
	VideoTokenMeter func(context.Context, domain.VideoTokenTerms) (int64, error)
}

// New composes the gateway transport and credential cryptography.
func New(database *gorm.DB, cfg config.Config) (*Runtime, error) {
	r := &Runtime{DB: database}
	if cfg.MilvusOrigin != "" {
		index, err := milvus.New(cfg.MilvusOrigin, cfg.MilvusToken)
		if err != nil {
			return nil, err
		}
		r.Vectors = index
	}
	if cfg.AgentVideoMeteringEnabled {
		meter, err := runtimeclient.NewVideoTokenMeter(cfg.AgentOrigin, cfg.AgentServiceToken)
		if err != nil {
			return nil, err
		}
		r.VideoTokenMeter = meter
	}
	if cfg.AgentGatewayEnabled {
		gw, err := runtimeclient.NewGatewayClient(cfg.AgentOrigin, cfg.AgentServiceToken)
		if err != nil {
			return nil, err
		}
		r.AgentGateway = gw
	}
	if cfg.CredentialPrivateKeyPEM != "" || cfg.CredentialPrivateKeyFile != "" {
		private, err := cfg.CredentialPrivateBytes()
		if err != nil {
			return nil, err
		}
		defer clear(private)
		keys, err := credentialseal.NewUnsealer(cfg.CredentialKeyID, private)
		if err != nil {
			return nil, err
		}
		r.Keys = keys
		baseProvider := provider.New(keys, nil).WithMediaReferences(r.mediaReferences)
		if r.AgentGateway != nil {
			r.Provider = NewAgentGatewayProvider(r.AgentGateway, keys, baseProvider)
		} else {
			r.Provider = baseProvider
		}
	}
	if cfg.CredentialPublicKeyPEM != "" || cfg.CredentialPublicKeyFile != "" {
		public, err := cfg.CredentialPublicBytes()
		if err != nil {
			return nil, err
		}
		r.Sealer, err = credentialseal.NewSealer(cfg.CredentialKeyID, public)
		if err != nil {
			return nil, err
		}
	}
	return r, nil
}

// Store binds request authority to the exact current actor.
func (r *Runtime) Store(actor identity.Principal) *pg.Store { return pg.New(r.DB, actor, Authority) }
