// Package aigateway composes the rebuilt AI business boundary with Identity and Creation.
package aigateway

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/credentialseal"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	gwredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	gwcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// Authority rechecks the live session and Creation write scope in the consumer transaction.
func Authority(ctx context.Context, tx *gorm.DB, actor identity.Principal, scope, project uuid.UUID, admin bool) error {
	if admin {
		err := identitypg.NewStore(tx).CheckPlatformSession(ctx, actor, time.Now)
		if errors.Is(err, identity.ErrSessionInvalid) || errors.Is(err, identity.ErrForbidden) {
			return domain.ErrForbidden
		}
		return err
	}
	if _, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, scope, true); err != nil {
		return domain.ErrForbidden
	}
	return projectScope(ctx, tx, scope, project)
}

// ReadAuthority rechecks the live session and Creation read scope without requiring
// write membership or rejecting archived projects.
func ReadAuthority(ctx context.Context, tx *gorm.DB, actor identity.Principal, scope, project uuid.UUID, admin bool) error {
	if admin {
		err := identitypg.NewStore(tx).CheckPlatformSession(ctx, actor, time.Now)
		if errors.Is(err, identity.ErrSessionInvalid) || errors.Is(err, identity.ErrForbidden) {
			return domain.ErrForbidden
		}
		return err
	}
	if _, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, scope, false); err != nil {
		if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, identity.ErrSessionInvalid) || errors.Is(err, identity.ErrForbidden) {
			return domain.ErrForbidden
		}
		// Keep database conflicts identifiable to authorized snapshot readers.
		return err
	}
	return readableProjectScope(ctx, tx, actor.OrgID, scope, project)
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

func readableProjectScope(ctx context.Context, tx *gorm.DB, org, scope, project uuid.UUID) error {
	if project == uuid.Nil {
		return nil
	}
	found, err := pgworkspace.LockReadableProjectForScope(ctx, tx, org, scope, project)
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
	Channels     *gwcatalog.Store
	CanvasInputs CanvasGenerationReader
	Keys         provider.Keys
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
}

// New composes the gateway transport and credential cryptography.
func New(database *gorm.DB, cfg config.Config) (*Runtime, error) {
	r := &Runtime{DB: database}
	// Only local dev environments may derive a fallback gateway master key.
	// Non-local environments fail closed unless GLOWLOOM_GATEWAY_MASTER_KEYS is explicitly configured.
	fallbackSeed := ""
	if cfg.Env == "local" || cfg.Env == "" {
		fallbackSeed = cfg.CredentialRequestMACKey
		if fallbackSeed == "" {
			fallbackSeed = cfg.IdentityKey
		}
		if fallbackSeed == "" && cfg.Env == "local" {
			fallbackSeed = "glowloom-local-dev-gateway-key-0000"
		}
	}
	if cfg.GatewayMasterKeys != "" || fallbackSeed != "" {
		keyring, err := gwcrypto.NewKeyring(cfg.GatewayMasterKeys, fallbackSeed)
		if err != nil {
			return nil, fmt.Errorf("configure unified gateway keyring: %w", err)
		}
		r.Channels = gwcatalog.NewStore(database, keyring).WithPublication(PublicationReader)
	} else if cfg.Env != "" && cfg.Env != "local" {
		return nil, fmt.Errorf("configure unified gateway keyring: GLOWLOOM_GATEWAY_MASTER_KEYS is required in %s", cfg.Env)
	}
	if gwOrigin := cfg.AIGatewayOrigin; gwOrigin != "" {
		gw, err := runtimeclient.NewGatewayClient(gwOrigin, cfg.AIGatewayServiceToken)
		if err != nil {
			return nil, err
		}
		r.AgentGateway = gw
	}
	if cfg.CredentialPrivateKeyPEM != "" {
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
	}
	if r.AgentGateway != nil {
		baseProvider := provider.New(r.Keys, nil).WithMediaReferences(r.mediaReferences).WithMediaGateway(r.AgentGateway).WithReadGateway(r.AgentGateway)
		dispatch := NewAgentGatewayProvider(r.AgentGateway, r.Keys, baseProvider)
		if r.Channels != nil {
			dispatch.WithChannelKeys(r.Channels)
		}
		r.Provider = dispatch
	}
	if cfg.CredentialPublicKeyPEM != "" {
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
func (r *Runtime) Store(actor identity.Principal) *pg.Store {
	return pg.New(r.DB, actor, Authority).WithPlanner(r.Provider)
}

// CorrectionProof verifies the password proof after platform role and session authorization.
func CorrectionProof(ctx context.Context, tx *gorm.DB, actor identity.Principal) error {
	return identitypg.NewStore(tx).CheckRecentSession(ctx, actor, time.Now)
}
