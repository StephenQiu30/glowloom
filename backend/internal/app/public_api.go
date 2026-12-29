package app

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	"github.com/StephenQiu30/glowloom-server/backend/internal/datacenter"

	obshttp "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/http"
	obskafka "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/kafka"
	obspg "github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/postgres"

	"github.com/google/uuid"

	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	insightswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/insights"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	copywire "github.com/StephenQiu30/glowloom-server/backend/internal/app/projectcopy"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	"github.com/StephenQiu30/glowloom-server/backend/internal/observability/adapter/memory"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	biblehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/http"
	bibleapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	canvashttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/http"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	prompthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/http"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	scripthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/http"
	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	scriptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	subjecthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/adapter/http"
	subjectapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	billinghttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/http"
	billingredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/redis"
	cataloghttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/paramvalidation"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/gltf"
	mediahttp "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/http"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	toolhttp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/http"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// NewBusinessRouter assembles the public workspace API.
// Its stores are the same injected dependencies used by the API role, but it
// does not start the Agent control delivery loop.
// @title Glowloom API
// @version 0.1
// @description Glowloom local workspace API for projects, canvases, media, scripts, bible, model catalog and operations.
// @BasePath /
func NewBusinessRouter(logger *zap.Logger, ready ReadyCheck, tp trace.TracerProvider, cfg config.Config, database *gorm.DB, storage *objectstorage.Registry, sessions identityruntime.SessionDependencies, lifetime ...context.Context) (*gin.Engine, error) {
	routes, err := newBusinessRouter(logger, ready, tp, cfg, database, database, database, storage, sessions, nil, lifetime...)
	if err != nil {
		return nil, err
	}
	return routes.router, nil
}

// CanvasFixture supplies in-process routes only to integration test assemblies.
type CanvasFixture interface {
	Workspace(*pgworkspace.Store, *gorm.DB) *pgworkspace.Store
	Register(context.Context, *gorm.DB, config.Config, *identityhttp.EmailAuthHandler, *gin.RouterGroup, *gin.RouterGroup, *gin.RouterGroup) (func(uuid.UUID), canvasapp.AssetCreationStore)
	Role(*gorm.DB, config.Config) bibleapp.LibraryRoleCanvas
}

// NewFixtureRouter requires explicit integration dependencies.
func NewFixtureRouter(fixture CanvasFixture, logger *zap.Logger, ready ReadyCheck, tp trace.TracerProvider, cfg config.Config, database *gorm.DB, storage *objectstorage.Registry, sessions identityruntime.SessionDependencies, lifetime ...context.Context) (*gin.Engine, error) {
	routes, err := newBusinessRouter(logger, ready, tp, cfg, database, database, database, storage, sessions, fixture, lifetime...)
	if err != nil {
		return nil, err
	}
	return routes.router, nil
}

type businessRoutes struct {
	waitDiagnostics      func()
	router               *gin.Engine
	deliverAgentControls func(context.Context)
}

func newBusinessRouter(logger *zap.Logger, ready ReadyCheck, tp trace.TracerProvider, cfg config.Config, database, logDatabase, analysisDatabase *gorm.DB, storage *objectstorage.Registry, sessions identityruntime.SessionDependencies, fixture CanvasFixture, lifetime ...context.Context) (*businessRoutes, error) {
	if database == nil {
		return nil, fmt.Errorf("public API requires database")
	}
	if cfg.ObjectStorage == nil || storage == nil {
		return nil, fmt.Errorf("public API requires unified object storage configuration")
	}
	if cfg.PublicOrigin == "" && cfg.Env == "local" {
		cfg.PublicOrigin = "http://localhost:3000"
	}
	if err := config.ValidatePublicOrigin(cfg.PublicOrigin, cfg.Env); err != nil {
		return nil, err
	}
	if _, _, err := net.SplitHostPort(cfg.HTTPAddr); err != nil {
		return nil, fmt.Errorf("%w: invalid HTTP listener address", config.ErrInvalid)
	}
	diagnostics := memory.NewBuffer(4096, 24*time.Hour, time.Now)
	collector := obspg.NewCollector(logDatabase, cfg.Env)
	mode := cfg.DiagnosticMode()
	recorders := []obshttp.Recorder{diagnostics}
	monitor := obshttp.NewMonitor()
	var localRequests *obspg.LocalRequests
	if mode == "local" && len(lifetime) > 0 {
		localRequests = obspg.NewLocalRequests(collector)
		recorders = append(recorders, localRequests)
	}
	var stream *obskafka.Requests
	started := false
	if mode == "kafka" && len(lifetime) > 0 {
		var openErr error
		stream, openErr = obskafka.Open(cfg.KafkaBrokers, cfg.Env, collector, monitor)
		if openErr != nil {
			return nil, openErr
		}
		defer func() {
			if !started {
				stream.Close()
			}
		}()
		recorders = append(recorders, stream)
	}
	router := NewRouter(logger, ready, tp, recorders...)
	if cfg.MetricsToken != "" {
		router.Use(monitor.Middleware())
		router.GET("/internal/metrics", gin.WrapH(monitor.Handler(cfg.MetricsToken)))
	}
	if stream != nil {
		obshttp.RegisterWebSource(router, stream, cfg.LogIngestToken, time.Now)
	}
	if err := router.SetTrustedProxies(nil); err != nil {
		return nil, err
	}
	activity := datacenter.NewCollector(cfg.Env)
	router.Use(activity.Capture(), httpapi.Middleware(cfg.PublicOrigin))
	router.HandleMethodNotAllowed = true
	router.NoRoute(func(c *gin.Context) { httpapi.WriteProblem(c, 404, "not_found", nil) })
	router.NoMethod(func(c *gin.Context) { httpapi.WriteProblem(c, 405, "method_not_allowed", nil) })
	api := router.Group("/api", func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Next()
	})
	protected := api.Group("")
	socketLifetime := context.Background()
	if len(lifetime) > 0 && lifetime[0] != nil {
		socketLifetime = lifetime[0]
	}
	var canvasBindings agentwire.CanvasBindingReader
	var generationInputs aigateway.CanvasGenerationReader
	promptSources := subjectwire.NewPromptSources
	var assetInventory canvasapp.AssetInventory
	var roleOwner biblewire.RoleCanvasOwner
	var copyOwner pgcanvas.CopyOwner
	var projection pgcanvas.ProductionReader
	var creator canvasapp.AssetCreationStore
	var assetRuntime canvasapp.YjsCommandRuntime
	if fixture != nil {
		localRuntime := yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken)
		context.AfterFunc(socketLifetime, func() { _ = localRuntime.Close() })
		assetRuntime = localRuntime
	}
	commands := pgcanvas.NewAssetCommandStore(database, canvaswire.NewAssetMutationAuthority(assetRuntime))
	workspaceStore := workspacewire.ProvideWorkspaceLifecycleStore(database)
	if fixture == nil {
		lifecycle, err := canvaswire.NewLifecycleClient(cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken)
		if err != nil {
			return nil, err
		}
		context.AfterFunc(socketLifetime, func() { _ = lifecycle.Close() })
		canvasBindings = lifecycle
		generationInputs = lifecycle
		promptSources = subjectwire.IndependentPromptSources(lifecycle)
		assetInventory = lifecycle
		roleOwner = lifecycle
		copyOwner = lifecycle
		projection = lifecycle
		commands.WithAssetOwner(lifecycle)
		creator = canvaswire.NewIndependentAssetCreator(database, lifecycle)
		workspaceStore = workspaceStore.WithCreationCanvasCheck(lifecycle.HasDocument).WithShotReader(lifecycle.ShotExists)
	} else {
		workspaceStore = fixture.Workspace(workspaceStore, database)
	}
	subjectObjects := subjectwire.UseRegistry(storage)
	emailAuth, err := identityruntime.NewAuth(database, cfg, time.Now)
	if err != nil {
		return nil, fmt.Errorf("configure email authentication: %w", err)
	}
	if err := identityruntime.ConfigureSessionSecurity(emailAuth, cfg, sessions); err != nil {
		return nil, fmt.Errorf("configure session security: %w", err)
	}
	auth, registerSelf, err := identityruntime.RegisterSelf(database, emailAuth, cfg, subjectObjects.Registry(), api, time.Now, canvasBindings)
	if err != nil {
		return nil, fmt.Errorf("configure self account services: %w", err)
	}
	auth.Register(api)
	notifications := identityhttp.NewNotificationHandler(identityapp.NewNotifications(pgidentity.NewNotificationStore(database), time.Now))
	notifications.RegisterPublic(api)
	identityhttp.NewAuthPolicyHandler(identityapp.NewAuthPolicyQuery(pgidentity.NewStore(database), cfg.SMTPEnabled && cfg.IdentityMailSourceHourlyLimit > 0 && cfg.IdentityMailGlobalHourlyLimit > 0)).Register(api)
	protected.Use(auth.RequireSession())
	registerSelf(protected)
	notifications.Register(protected)
	insightswire.Register(protected, database, diagnostics, time.Now)
	protected.POST("/analytics/activity", activity.Signal)
	dataCenter := datacenter.Store{Activity: activity, DB: analysisDatabase, Environment: cfg.Env, Clock: time.Now}
	dataCenter.Register(protected)
	if len(lifetime) > 0 && lifetime[0] != nil {
		go datacenter.Run(socketLifetime, analysisDatabase, logger)
	}
	center := obspg.NewCenter(logDatabase, cfg.Env, time.Now)
	center.SetMode(mode)
	obshttp.RegisterCenter(protected, center, time.Now)
	creditLimiter := billingredis.NewCreditCommandLimiter(sessions.RedisClient, cfg.CreditCommandRequestsPerMinute, cfg.CreditCommandMaxAmountMicros, cfg.CreditCommandMaxDailyMicros)
	resolveProviderLogoURLs := func(ctx context.Context, assets []uuid.UUID) map[uuid.UUID]string {
		ttl := cfg.ObjectStorage.Access.PreviewTTL
		if ttl < time.Second || ttl > 15*time.Minute || subjectObjects.Routed == nil {
			return nil
		}
		refs, err := pgmedia.NewAvatarAccess(database).ReadBoundProviderLogos(ctx, assets)
		if err != nil || len(refs) == 0 {
			return nil
		}
		currentNow := time.Now().UTC()
		signCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		urls := make(map[uuid.UUID]string, len(refs))
		for assetID, ref := range refs {
			if ref.Validate() != nil {
				continue
			}
			grant, err := subjectObjects.Routed.PresignGet(signCtx, ref, ttl)
			if err != nil || grant.URL == "" || !grant.ExpiresAt.After(currentNow) || grant.ExpiresAt.After(currentNow.Add(ttl+5*time.Second)) || grant.ExpiresAt.After(currentNow.Add(15*time.Minute)) {
				continue
			}
			urls[assetID] = grant.URL
		}
		return urls
	}
	identityProtected := protected.Group("")
	protected.Use(workspacehttp.RequireCreationScope(scopewire.ProvideRequestScopeAccess(database)))
	gatewayRuntime, err := registerAIGateway(router, api, identityProtected, protected, database, cfg, resolveProviderLogoURLs, sessions.RedisClient)
	if err != nil {
		return nil, err
	}
	gatewayRuntime.CanvasInputs = generationInputs
	gatewayRuntime.Objects = subjectObjects.Registry()
	protected.Use(workspacehttp.RequireProjectAccess(workspaceStore))
	billinghttp.NewWalletHandler(gatewayRuntime.Wallet, gatewayRuntime.PersonalCreditActivity, creditLimiter).Register(protected)
	workspacehttp.NewHandler(workspaceapp.NewListProjectsQuery(workspaceStore), workspaceapp.NewCreateProjectCommand(workspaceStore, time.Now), workspaceapp.NewListStylePresetsQuery(workspaceStore)).Register(protected)
	workspacehttp.NewStyleLibraryHandler(workspaceapp.NewStyleLibrary(workspacewire.ProvideStyleLibraryStore(database))).Register(protected)
	workspacehttp.RegisterIndependentCreation(protected, workspaceStore.EnsureIndependentCreation)
	workspacehttp.NewProjectBudgetHandler(workspaceapp.NewProjectBudgetQuery(aigateway.Defaults{Runtime: gatewayRuntime})).Register(protected)
	workspacehttp.NewProjectLifecycleHandler(workspaceapp.NewProjectLifecycle(workspaceStore, time.Now)).Register(protected)
	workspacehttp.RegisterProjectMemory(protected, workspaceapp.NewProjectMemories(workspaceStore, time.Now))
	workspacehttp.RegisterProjectKnowledge(protected, workspacewire.NewProjectKnowledge(database))
	workspacehttp.NewProjectCreationRecoveryHandler(workspaceapp.NewProjectCreationRecoveryQuery(workspaceStore)).Register(protected)
	copies := copywire.ProvideProjectCopyStoreWithObjects(database, mediawire.NewMediaScopeAccess, copyOwner)
	transfers := mediawire.ProvideRoutedMediaTransferStore(database)
	workspacehttp.NewProjectCopyHandler(workspaceapp.NewProjectCopyService(copies, time.Now)).Register(protected)
	mediahttp.NewTransferHandler(transfers, resolveLegacyMediaActor).Register(protected)
	purgeStore := mediawire.ProvideIndependentCanvasMediaPurgeStore(database)
	if fixture != nil {
		purgeStore = mediawire.ProvideMediaPurgeStore(database)
	}
	mediahttp.NewPurgeHandler(purgeStore, resolveLegacyMediaActor).Register(protected)
	usage := mediawire.ProvideRoutedMediaStorageUsage(database, subjectObjects.Registry(), cfg.ObjectStorage)
	mediahttp.NewStorageUsageHandler(usage, resolveLegacyMediaActor).Register(protected)
	workspacehttp.NewProjectFolderHandler(workspaceapp.NewProjectFolders(workspacewire.ProvideProjectFolderStore(database), time.Now)).Register(protected)
	var notifyCanvas func(uuid.UUID)
	socketRoutes := api.Group("")
	socketRoutes.Use(auth.RequireSession())
	canvashttp.RegisterInformation(protected, canvaswire.NewInformation(database, canvasBindings))
	if fixture != nil {
		notifyCanvas, creator = fixture.Register(socketLifetime, database, cfg, auth, socketRoutes, identityProtected, protected)
	} else if cfg.CanvasHTTPOrigin != "" {
		if err := registerCanvasGatewayProxy(api, cfg.CanvasHTTPOrigin); err != nil {
			return nil, fmt.Errorf("configure canvas gateway proxy: %w", err)
		}
	}
	billinghttp.RegisterWalletLive(socketLifetime, socketRoutes, cfg.PublicOrigin, sessions.RedisClient, func(ctx context.Context, r *http.Request, scope uuid.UUID, csrf string) error {
		actor, err := auth.AuthenticateSocket(ctx, r, csrf)
		if err != nil {
			return err
		}
		_, err = scopewire.ProvideRequestScopeAccess(database).Resolve(ctx, actor, scope, false)
		return err
	})
	canvashttp.NewAssetHandler(canvasapp.NewAssetQuery(pgcanvas.NewAssetStore(database, canvaswire.AssetAuthority).WithInventory(assetInventory))).Register(protected)
	canvashttp.NewAssetCreationHandler(canvasapp.NewAssetCreator(creator)).Register(protected)
	canvashttp.NewAssetCommandHandler(canvasapp.NewAssetCommands(commands)).WithNotification(notifyCanvas).Register(protected)
	assetReader := pgmedia.NewScopedStore(database, mediawire.NewMediaScopeAccess)
	documentReader := pgmedia.NewScopedDocumentSourceStore(database, mediawire.NewMediaScopeAccess)
	assetQuery := mediaapp.NewRoutedAssetQuery(assetReader, subjectObjects.Routed, cfg.ObjectStorage.Access.PreviewTTL).WithPreviewAccess(scopewire.PreviewAccess(database, mediawire.IdentityActor))
	documents := mediaapp.NewRoutedDocumentSources(documentReader, subjectObjects.Routed).WithPreviewAccess(scopewire.PreviewAccess(database, mediawire.IdentityActor))
	mediahttp.NewHandler(assetQuery, resolveLegacyMediaActor).Register(protected)
	mediahttp.NewVoiceLibraryHandler(assetReader, resolveLegacyMediaActor).Register(protected)
	mediahttp.NewDocumentHandler(documents, resolveLegacyMediaActor).Register(protected)
	library := pgmedia.NewScopedLibraryStore(database, mediawire.NewMediaLibraryProjectAccess, time.Now, mediawire.NewMediaScopeAccess)
	mediahttp.NewLibraryHandler(library, resolveLegacyMediaActor).Register(protected)
	libraryQuery := mediaapp.NewRoutedLibraryMediaQuery(library, subjectObjects.Routed, subjectObjects.Routed, cfg.ObjectStorage.Access.PreviewTTL).WithPreviewAccess(scopewire.PreviewAccess(database, mediawire.IdentityActor))
	mediahttp.NewLibraryMediaHandler(libraryQuery, resolveLegacyMediaActor).Register(protected)
	scripts := scriptwire.ProvideReviewedServices(database, subjectObjects.Registry(), agentwire.EpisodeImpact)
	scripthttp.RegisterSceneInventory(protected, scripts.Inventory, resolveLegacyScriptActor)
	scripthttp.RegisterOccurrences(protected, scripts.Occurrences, resolveLegacyScriptActor)
	scripthttp.RegisterQuality(protected, scripts.Quality, func(c *gin.Context) (scriptapp.Actor, error) {
		if identityhttp.Principal(c).PlatformRole != "platform_admin" {
			return scriptapp.Actor{}, scriptapp.ErrForbidden
		}
		return resolveLegacyScriptActor(c)
	})
	scripthttp.NewSourceHandler(scripts.Sources, resolveLegacyScriptActor).Register(protected)
	scripthttp.NewSourceRecoveryHandler(scripts.Recovery, resolveLegacyScriptActor).Register(protected)
	scripthttp.NewReviewHandler(scripts.Episodes, scripts.History, resolveLegacyScriptActor).Register(protected)
	scripthttp.NewVersionHandler(scripts.History, scripts.Adopt, resolveLegacyScriptActor).Register(protected)
	scripthttp.NewImportHandler(scripts.Imports, resolveLegacyScriptActor).Register(protected)
	modelValidator, err := gltf.NewValidator()
	if err != nil {
		return nil, fmt.Errorf("configure model upload validation: %w", err)
	}
	uploadStore := pgmedia.NewScopedStore(database, mediawire.NewMediaScopeAccess)
	registry := subjectObjects.Registry()
	scopedUpload := mediaapp.NewRoutedUploadService(uploadStore, uploadStore, pgmedia.NewUploadAdmission(uploadStore), mediaflow.NewUploadProber(modelValidator), mediawire.ProvideUploadNormalizer(), mediaflow.FFUploadRenderer{}, mediaobjects.NewRoutedUploadObjects(registry, pgmedia.NewStorageRoutes(database)), time.Now)
	uploadHandler := mediahttp.NewUploadHandler(scopedUpload, resolveLegacyMediaActor)
	uploadHandler.Register(protected)
	videoLinks, err := mediaflow.NewPublicVideoLinkResolver(mediaflow.VideoLinkResolverOptions{})
	if err != nil {
		return nil, fmt.Errorf("configure public video links: %w", err)
	}
	mediahttp.NewVideoLinkHandler(mediaapp.NewVideoLinkService(scopedUpload, videoLinks), resolveLegacyMediaActor).Register(protected)
	packages := mediawire.ProvideRoutedMediaPackages(database, registry, scopedUpload)
	mediahttp.NewPackageHandler(packages, resolveLegacyMediaActor).Register(protected)
	exports := mediawire.ProvideRoutedMediaExportStore(database, mediawire.NewMediaScopeAccess, projection)
	exportQuery := toolapp.NewRoutedExportQuery(exports, subjectObjects.Routed, subjectObjects.Routed, cfg.ObjectStorage.Access.PreviewTTL)
	exportQuery.WithLaunchOrigin(cfg.PublicOrigin)
	exportHandler := toolhttp.NewHandler(exports, exportQuery)
	exportHandler.Register(protected)
	exportHandler.RegisterLaunch(api)
	depths := mediawire.ProvideRoutedMediaDepthStore(database, cfg.VideoDepthPythonPath != "", mediawire.NewMediaScopeAccess, projection)
	depthQuery := toolapp.NewRoutedDepthQuery(depths, subjectObjects.Routed, subjectObjects.Routed, cfg.ObjectStorage.Access.PreviewTTL)
	toolhttp.NewDepthHandler(depths, depthQuery).Register(protected)
	parameterValidator, err := paramvalidation.NewValidator()
	if err != nil {
		return nil, fmt.Errorf("configure model parameter validation: %w", err)
	}
	bibleStore := biblewire.ProvideBibleStoreWithObjects(database, subjectObjects.Registry(), parameterValidator).
		WithLibraryRoleCanvas(func(tx *gorm.DB) bibleapp.LibraryRoleCanvas {
			if fixture == nil {
				return biblewire.IndependentRoleCanvas(tx, roleOwner)
			}
			return fixture.Role(tx, cfg)
		})
	definitions := bibleapp.NewService(bibleStore, time.Now)
	biblehttp.NewHandler(definitions, resolveLegacyBibleActor).WithNotification(notifyCanvas).Register(protected)
	mediahttp.NewAssetDownloadHandler(mediawire.ProvideAssetDownloads(database, subjectObjects.Routed), resolveLegacyMediaActor).Register(protected)
	voiceJobs := aigateway.NewVoiceJobs(gatewayRuntime)
	subjectStore := subjectwire.NewStore(database, subjectObjects, voiceJobs.CapabilityInTransaction)
	subjecthttp.NewHandler(subjectapp.NewService(subjectStore, time.Now), subjectStore).Register(protected)
	subjecthttp.NewVoiceHandler(voiceJobs).Register(protected)
	subjecthttp.NewFileHandler(subjectwire.NewFiles(database, subjectObjects)).Register(protected)
	subjecthttp.NewSourceHandler(subjectwire.NewSourceLibrary(database, subjectObjects, cfg.ObjectStorage.Access.PreviewTTL), uploadHandler).Register(protected)
	cataloghttp.NewHandler(catalogapp.NewListModelsQuery(aigateway.Catalog{DB: database}).WithLogoURLs(resolveProviderLogoURLs)).Register(protected)
	workspacehttp.NewModelDefaultsHandler(workspaceapp.NewModelDefaultsService(aigateway.Defaults{Runtime: gatewayRuntime}, time.Now)).Register(protected)
	prompthttp.NewHandler(promptapp.NewPreferences(promptwire.ProvidePreferenceStore(database), time.Now), resolveLegacyPromptActor).Register(identityProtected)
	prompthttp.NewDraftHandler(promptwire.ProvideDraftStore(database, promptSources), resolveLegacyPromptActor).Register(protected)
	documentExtractor := scriptwire.NewSourceExtractor()
	var agentCanvasRuntime canvasapp.YjsCommandRuntime
	if fixture != nil {
		localRuntime := yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken)
		context.AfterFunc(socketLifetime, func() { _ = localRuntime.Close() })
		agentCanvasRuntime = localRuntime
	}
	agentOptions := AgentBoundaryOptions{SearchCache: sessions.RedisClient, SearchKey: cfg.AgentSearchKey, SearchScopes: cfg.AgentSearchScopes, Definitions: definitions, Gateway: gatewayRuntime, DocumentExtractor: documentExtractor, Origin: cfg.AgentOrigin, ServiceToken: cfg.AgentServiceToken, BusinessToken: cfg.AgentBusinessToken, GatewayBusinessToken: cfg.AIGatewayBusinessToken, BusinessGRPCAddr: cfg.AgentBusinessGRPCAddr, MediaObjects: subjectObjects.Routed, SourceObjects: scriptobjects.NewRoutedStorage(registry, pgmedia.NewStorageRoutes(database)), CanvasRuntime: agentCanvasRuntime, CanvasNotify: notifyCanvas}
	if gatewayRuntime.Provider != nil {
		agentOptions.Model = gatewayRuntime.AgentModel
		agentOptions.ModelRecover = gatewayRuntime.AgentRecover
	}
	if cfg.CanvasAuthorityToken != "" {
		if cfg.CanvasAuthorityToken == cfg.CanvasRuntimeToken {
			return nil, fmt.Errorf("canvas authority and runtime credentials must be independent")
		}
		agentOptions.CanvasAuthorityToken = cfg.CanvasAuthorityToken
		agentOptions.CanvasAuthority = func(grants agentwireCanvasGrants) canvaspb.CanvasAuthorityServer {
			return canvaswire.NewAuthorityServer(grants, canvaswire.SocketAuthority(database, auth), cfg.CanvasAuthorityToken, cfg.PublicOrigin).
				WithProjectSocketAuthority(canvaswire.WorkspaceProjectSocketAuthority(database, auth)).
				WithGrantProjectAuthority(canvaswire.WorkspaceGrantProjectAuthority(database)).
				WithMediaFacts(database)
		}
	}
	agentOptions.CanvasBindings = canvasBindings
	deliverAgentControls, err := registerAgentBoundary(socketLifetime, router, api, protected, database, agentOptions, logger)
	if err != nil {
		return nil, fmt.Errorf("configure agent boundary: %w", err)
	}
	rebuiltHistory := aigateway.History{Creation: aigateway.Creation{Runtime: gatewayRuntime}}
	operationhttp.NewPersonalHistoryHandler(operationapp.NewPersonalHistoryQuery(rebuiltHistory)).Register(protected)
	operationhttp.NewPersonalHistoryCommandHandler(operationapp.NewPersonalHistoryCommander(rebuiltHistory)).Register(protected)
	operationhttp.NewHistoryPublicationHandler(operationapp.NewHistoryPublisher(rebuiltHistory), operationapp.NewPublishedWorkQuery(rebuiltHistory, operationwire.PublicationMedia(subjectObjects.Routed))).Register(protected, api)
	var diagnosticsWG sync.WaitGroup
	if len(lifetime) > 0 {
		diagnosticsWG.Go(func() { activity.Run(socketLifetime, analysisDatabase, logger) })
		switch {
		case stream != nil:
			started = true
			diagnosticsWG.Go(func() { defer stream.Close(); stream.Run(socketLifetime, logger) })
			diagnosticsWG.Go(func() { collector.RunFacts(socketLifetime) })
		case localRequests != nil:
			diagnosticsWG.Go(func() { localRequests.Run(socketLifetime, logger) })
			diagnosticsWG.Go(func() { collector.RunFacts(socketLifetime) })
		default:
			diagnosticsWG.Go(func() { collector.RunRetention(socketLifetime) })
		}
		if cfg.MetricsToken != "" {
			diagnosticsWG.Go(func() { monitor.ObserveOutbox(socketLifetime, collector.OutboxBacklog) })
		}
		stopLaunchCleanup := mediawire.StartExportLaunchCleanup(socketLifetime, exports, logger)
		context.AfterFunc(socketLifetime, stopLaunchCleanup)
	}
	return &businessRoutes{waitDiagnostics: diagnosticsWG.Wait, router: router, deliverAgentControls: deliverAgentControls}, nil
}

func resolveLegacyScriptActor(c *gin.Context) (scriptapp.Actor, error) {
	if c == nil {
		return scriptapp.Actor{}, scriptapp.ErrSessionInvalid
	}
	actor := scriptwire.Actor(identityhttp.Principal(c))
	if actor.ID == uuid.Nil || actor.SessionID == uuid.Nil || actor.CredentialEpoch < 1 {
		return scriptapp.Actor{}, scriptapp.ErrSessionInvalid
	}
	return actor, nil
}

func resolveLegacyMediaActor(c *gin.Context) (mediaapp.Actor, error) {
	if c == nil {
		return mediaapp.Actor{}, mediaapp.ErrSessionInvalid
	}
	principal := identityhttp.Principal(c)
	actor := mediaapp.Actor{ID: principal.ID, OrgID: principal.OrgID, ScopeID: principal.ScopeID, SessionID: principal.SessionID, CredentialEpoch: principal.CredentialEpoch, PlatformEpoch: principal.PlatformEpoch}
	if actor.ID == uuid.Nil || actor.SessionID == uuid.Nil || actor.CredentialEpoch < 1 {
		return mediaapp.Actor{}, mediaapp.ErrSessionInvalid
	}
	return actor, nil
}

func resolveLegacyPromptActor(c *gin.Context) (promptapp.Actor, error) {
	if c == nil {
		return promptapp.Actor{}, promptapp.ErrSessionInvalid
	}
	actor := identityhttp.Principal(c)
	if actor.ID == uuid.Nil || actor.SessionID == uuid.Nil || actor.CredentialEpoch < 1 {
		return promptapp.Actor{}, promptapp.ErrSessionInvalid
	}
	return promptwire.ActorFromPrincipal(actor), nil
}

func resolveLegacyBibleActor(c *gin.Context) (bibleapp.Actor, error) {
	if c == nil {
		return bibleapp.Actor{}, bibleapp.ErrSessionInvalid
	}
	actor := identityhttp.Principal(c)
	if actor.ID == uuid.Nil || actor.SessionID == uuid.Nil || actor.CredentialEpoch < 1 {
		return bibleapp.Actor{}, bibleapp.ErrSessionInvalid
	}
	return biblewire.Actor(actor), nil
}
