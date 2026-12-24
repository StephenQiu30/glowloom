// Package identityruntime composes email identity and owned mail delivery in the existing process.
package identityruntime

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.uber.org/zap"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/credentialproof"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identitymail "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/mail"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediahttp "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/http"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// NewAuth composes email authentication against an existing connection.
// Loading this runtime neither changes the schema nor enables registration.
func NewAuth(database *gorm.DB, cfg config.Config, now func() time.Time) (*identityapp.Auth, error) {
	protector, err := credentialproof.LoadValue(cfg.IdentityKey)
	if err != nil {
		return nil, err
	}
	return identityapp.NewEmailAuth(pgidentity.NewInvitationEmailStore(database, func(tx *gorm.DB) identityapp.TeamGovernance {
		return pgworkspace.NewTeamGovernance(tx, pggateway.NewTeamCreditBook(tx))
	}), protector, identityapp.EmailPolicy{
		TermsVersion: identityapp.DefaultTermsVersion, SourceHourlyLimit: cfg.IdentityMailSourceHourlyLimit, GlobalHourlyLimit: cfg.IdentityMailGlobalHourlyLimit,
	}, now), nil
}

// NewMailDelivery uses the same private key and existing SMTP channel.
func NewMailDelivery(store identityapp.MailDeliveryStore, cfg config.Config, now func() time.Time) (*identityapp.MailDelivery, error) {
	if !cfg.SMTPEnabled {
		return nil, errors.New("identity SMTP is disabled")
	}
	protector, err := credentialproof.LoadValue(cfg.IdentityKey)
	if err != nil {
		return nil, err
	}
	sender, err := identitymail.NewSender(identitymail.SMTPConfig{Host: cfg.SMTPHost, Port: cfg.SMTPPort, TLSMode: cfg.SMTPTLSMode, Username: cfg.SMTPUsername, Password: cfg.SMTPPassword, FromEmail: cfg.SMTPFromEmail, FromName: cfg.SMTPFromName, PublicOrigin: cfg.PublicOrigin})
	if err != nil {
		return nil, err
	}
	return identityapp.NewMailDelivery(store, protector, sender, now), nil
}

// RegisterSelf installs public invitation preview and composes authenticated account services.
func RegisterSelf(database *gorm.DB, auth *identityapp.Auth, cfg config.Config, registry *objectstorage.Registry, public *gin.RouterGroup, now func() time.Time, canvasBindings CanvasBindingReader) (*http.EmailAuthHandler, func(*gin.RouterGroup), error) {
	if registry == nil || cfg.ObjectStorage == nil {
		return nil, nil, objectstorage.ErrUnavailable
	}
	protector, err := credentialproof.LoadValue(cfg.IdentityKey)
	if err != nil {
		return nil, nil, err
	}
	sessions := http.NewSessionDirectoryHandler(identityapp.NewSessionDirectory(pgidentity.NewSessionDirectoryStore(database), now), strings.HasPrefix(cfg.PublicOrigin, "https://"))
	handler := http.NewEmailAuthHandler(auth, cfg.PublicOrigin, strings.HasPrefix(cfg.PublicOrigin, "https://")).WithSessionRevocation(sessions.Revoke)
	governanceStore := pgidentity.NewGovernanceStore(database, func(tx *gorm.DB) identityapp.TeamGovernance {
		return pgworkspace.NewTeamGovernance(tx, pggateway.NewTeamCreditBook(tx))
	}).WithCanvasInvitationAccess(func(tx *gorm.DB) identityapp.CanvasInvitationAccess {
		return serviceCanvasInvitationAccess(tx, canvasBindings)
	})
	governance := identityapp.NewGovernance(governanceStore, protector, now)
	invitations := http.NewInvitationHandler(governance)
	invitations.RegisterPublic(public, cfg.PublicOrigin)
	profileStore := pgidentity.NewSelfProfileStore(database, func(tx *gorm.DB) identityapp.AvatarAccess { return pgmedia.NewAvatarAccess(tx) })
	routedObjects := mediaobjects.NewRoutedReadObjects(registry)
	shareAvatar := func(ctx context.Context, owner, asset uuid.UUID) (string, error) {
		ref, err := pgmedia.NewAvatarAccess(database).ReadOwnedAvatar(ctx, owner, asset)
		if err != nil {
			return "", err
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		grant, err := routedObjects.PresignGet(ctx, ref, cfg.ObjectStorage.Access.PreviewTTL)
		if err != nil {
			return "", err
		}
		if grant.URL == "" || !grant.ExpiresAt.After(now()) {
			return "", identityapp.ErrAvatarUnavailable
		}
		return grant.URL, nil
	}
	share := http.NewProfileShareHandler(identityapp.NewProfileShares(protector, profileStore.SharedProfile, shareAvatar), cfg.PublicOrigin)
	public.GET("/shared-profiles/:token", share.Read)
	return handler, func(group *gin.RouterGroup) {
		group.GET("/me/profile-share", share.Link)
		group.Use(http.WithLegacyGovernanceErrors(mapCreationGovernanceError))
		http.NewSelfProfileHandler(identityapp.NewSelfProfile(profileStore, now)).Register(group)
		http.NewEmailChangeHandler(identityapp.NewEmailChange(auth, pgidentity.NewEmailChangeStore(database), now), strings.HasPrefix(cfg.PublicOrigin, "https://")).Register(group)
		http.NewPlatformPasswordResetHandler(identityapp.NewPlatformPasswordReset(governanceStore, auth, now)).Register(group)
		resolveMediaActor := func(c *gin.Context) (mediaapp.Actor, error) { return mediawire.Actor(http.Principal(c)), nil }
		avatars := pgmedia.NewAvatarStore(database, mediawire.NewAvatarActorAccess, mediawire.NewStorageCleanupRoutes)
		avatarService := mediaapp.NewRoutedAvatarService(avatars, routedObjects, now)
		avatarQuery := mediaapp.NewRoutedAvatarQuery(avatars, routedObjects, now, cfg.ObjectStorage.Access.PreviewTTL)
		mediahttp.NewAvatarHandler(avatarService, avatarQuery, resolveMediaActor).Register(group)
		logos := pgmedia.NewProviderLogoStore(database, mediawire.NewAvatarActorAccess, mediawire.NewStorageCleanupRoutes)
		mediahttp.NewProviderLogoHandler(mediaapp.NewRoutedProviderLogoService(logos, routedObjects, now), mediaapp.NewProviderLogoQuery(logos, routedObjects, now, cfg.ObjectStorage.Access.PreviewTTL), resolveMediaActor).Register(group)
		sessions.Register(group)
		boundAvatarURLs := func(ctx context.Context, assets []uuid.UUID) map[uuid.UUID]string {
			ttl := cfg.ObjectStorage.Access.PreviewTTL
			if ttl < time.Second || ttl > 15*time.Minute {
				return nil
			}
			refs, err := pgmedia.NewAvatarAccess(database).ReadBoundAvatars(ctx, assets)
			if err != nil || len(refs) == 0 {
				return nil
			}
			currentNow := now().UTC()
			signCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			urls := make(map[uuid.UUID]string, len(refs))
			for assetID, ref := range refs {
				if ref.Validate() != nil {
					continue
				}
				grant, err := routedObjects.PresignGet(signCtx, ref, ttl)
				if err != nil || grant.URL == "" || !grant.ExpiresAt.After(currentNow) || grant.ExpiresAt.After(currentNow.Add(ttl+5*time.Second)) || grant.ExpiresAt.After(currentNow.Add(15*time.Minute)) {
					continue
				}
				urls[assetID] = grant.URL
			}
			return urls
		}
		directoryHandler := http.NewPlatformDirectoryHandler(identityapp.NewPlatformDirectory(pgidentity.NewPlatformDirectoryStore(database), protector, now).WithAvatarURLs(boundAvatarURLs))
		directoryHandler.Register(group)
		exportStore := pgidentity.NewDirectoryExportStore(database, mediawire.NewIdentityExportLedger)
		var exportService *identityapp.DirectoryExport
		exportObjects := mediaobjects.NewRoutedIdentityExportObjects(registry, exportStore)
		exportService = identityapp.NewRoutedDirectoryExport(exportStore, protector, exportObjects, now)
		http.NewDirectoryExportHandler(exportService, identityapp.NewDirectoryStatistics(pgidentity.NewPlatformDirectoryStore(database), now)).Register(group)
		governanceHandler := http.NewGovernanceHandler(governance)
		governanceHandler.Register(group)
		governanceHandler.RegisterBatch(group, handler, directoryHandler)
		invitations.Register(group)
		teams := pgworkspace.NewTeamProfileStore(database, func(tx *gorm.DB) workspaceapp.TeamActorAccess { return pgidentity.NewTeamActorStore(tx, protector) }, func(tx *gorm.DB) workspaceapp.TeamAvatarAccess { return pgmedia.NewAvatarAccess(tx) })
		teams.WithCredits(func(tx *gorm.DB) workspaceapp.TeamCreditBook { return pggateway.NewTeamCreditBook(tx) })
		teamService := workspaceapp.NewTeams(teams, now).WithAvatarURLs(boundAvatarURLs)
		workspacehttp.NewTeamHandler(teamService, workspaceapp.NewTeamDirectory(teams, protector, now).WithAvatarURLs(boundAvatarURLs)).Register(group)
		workspacehttp.NewTeamLifecycleHandler(teamService).Register(group)
		platformTeams := workspacehttp.NewPlatformTeamHandler(workspaceapp.NewPlatformTeams(teams, protector, now).WithAvatarURLs(boundAvatarURLs))
		platformTeams.Register(group)
		platformTeams.RegisterBatch(group, handler)
		teamAvatars := workspaceapp.NewRoutedTeamAvatars(teams, routedObjects, now, cfg.ObjectStorage.Access.PreviewTTL)
		workspacehttp.NewTeamAvatarHandler(teamAvatars).Register(group)
		http.NewEventHandler(identityapp.NewEventQuery(pgidentity.NewEventStore(database), protector, now)).Register(group)
		http.NewAccountDeletionHandler(identityapp.NewAccountDeletion(auth, pgidentity.NewAccountDeletionStore(database), now), strings.HasPrefix(cfg.PublicOrigin, "https://")).Register(group)
	}, nil
}

// StartMailLoop owns one cancellable mail runner in the existing API process.
// The caller must stop and join it before closing the injected database.
func StartMailLoop(ctx context.Context, database *gorm.DB, cfg config.Config, logger *zap.Logger) (func(), error) {
	if !cfg.SMTPEnabled {
		return func() {}, nil
	}
	delivery, err := NewMailDelivery(pgidentity.NewMailStore(database), cfg, time.Now)
	if err != nil {
		return nil, err
	}
	return StartMailRunner(ctx, delivery, logger, time.Second), nil
}

// BatchRunner executes one bounded identity work batch.
type BatchRunner interface {
	RunOnce(context.Context, int) (int, error)
}

// StartMailRunner owns delivery cancellation and joins the active batch on cleanup.
func StartMailRunner(ctx context.Context, delivery BatchRunner, logger *zap.Logger, interval time.Duration) func() {
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				if runCtx.Err() != nil {
					return
				}
				if _, err := delivery.RunOnce(runCtx, 20); err != nil && runCtx.Err() == nil {
					logger.Error("identity mail delivery attempt failed")
				}
			}
		}
	}()
	return func() { cancel(); <-done }
}

// StartDirectoryExportLoop owns bounded export work in the existing API process.
// It is independent of SMTP; the caller cancels and joins before closing the DB.
func StartDirectoryExportLoop(ctx context.Context, database *gorm.DB, cfg config.Config, registry *objectstorage.Registry, logger *zap.Logger) (func(), error) {
	if database == nil || registry == nil || cfg.ObjectStorage == nil {
		return nil, objectstorage.ErrUnavailable
	}
	protector, err := credentialproof.LoadValue(cfg.IdentityKey)
	if err != nil {
		return nil, err
	}
	store := pgidentity.NewDirectoryExportStore(database, mediawire.NewIdentityExportLedger)
	objects := mediaobjects.NewRoutedIdentityExportObjects(registry, store)
	service := identityapp.NewRoutedDirectoryExport(store, protector, objects, time.Now)
	return StartExportRunner(ctx, service, logger, 5*time.Second), nil
}

// StartExportRunner owns export cancellation and joins the active batch on cleanup.
func StartExportRunner(ctx context.Context, runner BatchRunner, logger *zap.Logger, interval time.Duration) func() {
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				if runCtx.Err() != nil {
					return
				}
				if _, err := runner.RunOnce(runCtx, 2); err != nil && runCtx.Err() == nil {
					logger.Error("identity directory export batch failed")
				}
			}
		}
	}()
	return func() { cancel(); <-done }
}
