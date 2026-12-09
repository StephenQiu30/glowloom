package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	scripttask "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/task"
	workspaceevent "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/event"
	workspacetask "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/task"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	operationtask "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/task"
	maintenancetask "github.com/StephenQiu30/glowloom-server/backend/internal/infra/maintenance/adapter/task"
	mediatask "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/task"
	tooltask "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/task"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	catalogwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/catalog"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	copywire "github.com/StephenQiu30/glowloom-server/backend/internal/app/projectcopy"
	realtimewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/realtime"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"

	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	auditevent "github.com/StephenQiu30/glowloom-server/backend/internal/audit/adapter/event"
	auditapp "github.com/StephenQiu30/glowloom-server/backend/internal/audit/application"
	operationstaging "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/staging"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	kafkainbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/kafka"
	pginbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/postgres"
	maintenanceapp "github.com/StephenQiu30/glowloom-server/backend/internal/infra/maintenance/application"
	pgoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/outbox/adapter/postgres"
	redisrealtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/adapter/redis"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	toolproject "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/editproject"
	toolff "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/ffmpeg"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
	outboxapp "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
	kafkaoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/kafka"
	pgoutboxrelay "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/redisconn"
)

func provideWorkerTrace(ctx context.Context, cfg config.Config, logger *zap.Logger) (trace.TracerProvider, func(), error) {
	return provideNamedTrace(ctx, cfg, logger, "worker")
}

func provideRelayTrace(ctx context.Context, cfg config.Config, logger *zap.Logger) (trace.TracerProvider, func(), error) {
	return provideNamedTrace(ctx, cfg, logger, "relay")
}

func provideBackendWorker(ctx context.Context, cfg config.Config, dbConn *db.Connection, queue string, _ *zap.Logger) (*taskruntime.Worker, func(), error) {
	owned, cancel := context.WithCancel(ctx)
	worker, err := buildBackendWorker(owned, cfg, dbConn, queue)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	stop, err := startStorageRuntime(owned, cfg, true, dbConn.DB)
	if err != nil {
		cancel()
		return nil, nil, err
	}
	return worker, func() { cancel(); stop() }, nil
}
func buildBackendWorker(ctx context.Context, cfg config.Config, dbConn *db.Connection, queue string) (*taskruntime.Worker, error) {
	handlers := map[string]taskruntime.Handler{}
	concurrency := 4
	switch queue {
	case "provider":
		if err := catalogwire.RegisterProvider(ctx, handlers, dbConn.DB, cfg); err != nil {
			return nil, err
		}
	case "flow":
		service := maintenanceapp.NewService(pgoutbox.NewPartitionStore(dbConn.DB), pginbox.NewStore(dbConn.DB))
		handlers = maintenancetask.Handlers(service)
		handlers[workspacetask.Retention] = workspacetask.RetentionHandler(NewProjectRetention(dbConn.DB))
	case "media":
		objects, err := subjectwire.OpenObjects(cfg)
		if err != nil {
			return nil, err
		}
		context.AfterFunc(ctx, objects.Close)
		registry := objects.Registry()
		handlers[evidencepg.TextIndexTask] = agentwire.TextIndexHandler(dbConn.DB)
		handlers[evidencepg.ScriptIndexTask] = agentwire.EvidenceIndexHandler(dbConn.DB, scriptobjects.NewRoutedStorage(registry, pgmedia.NewStorageRoutes(dbConn.DB)))
		var origins []string
		for _, raw := range strings.Split(cfg.MediaResultAllowedOrigins, ",") {
			if origin := strings.TrimSpace(raw); origin != "" {
				origins = append(origins, origin)
			}
		}
		receiptService := operationapp.NewRoutedProviderStageService(operationstaging.NewRoutedFactory(registry, pgmedia.NewStorageRoutes(dbConn.DB)), operationwire.ProvideOperationStore(dbConn.DB))
		activities, err := mediaflow.NewRoutedScopedActivitiesWithStaging(dbConn.DB, registry, mediaflow.DownloadPolicy{AllowedOrigins: origins, AllowTestLoopbackTLS: cfg.MediaAllowTestLoopbackTLS}, operationstaging.NewIngestReader(receiptService), mediawire.NewMediaWorkerScopeAccess, pgoperation.GeneratedMediaPersistence{})
		if err != nil {
			return nil, fmt.Errorf("configure media activities: %w", err)
		}

		managedResults := operationapp.NewRoutedManagedResults(operationstaging.NewRoutedFactory(registry, pgmedia.NewStorageRoutes(dbConn.DB)), operationwire.ProvideOperationStore(dbConn.DB))
		managedIngest := operationwire.NewRoutedIngestActivities(dbConn.DB, registry, managedResults, mediawire.NewMediaWorkerScopeAccess, operationwire.ProvideOperationStore(dbConn.DB))
		operationtask.RegisterMedia(handlers, operationwire.ProvideOperationStore(dbConn.DB), activities, managedIngest)
		exportRenderer, err := toolff.NewRenderer(mediaflow.FFProber{})
		if err != nil {
			return nil, fmt.Errorf("configure media export renderer: %w", err)
		}
		exports := mediawire.ProvideRoutedMediaExportStore(dbConn.DB, mediawire.NewMediaWorkerScopeAccess)
		exportWorker := toolapp.NewRoutedWorker(exports, mediawire.ToolObjects(dbConn.DB, registry), toolproject.NewRenderer(exportRenderer), mediaflow.FFProber{}, mediaflow.FFUploadRenderer{})
		handlers[tooltask.Export] = tooltask.ExportHandler(exportWorker, exports)
		depthWorker, depths, err := mediawire.ProvideMediaDepthWorker(dbConn.DB, registry, cfg)
		if err != nil {
			return nil, err
		}
		handlers[tooltask.Depth] = tooltask.DepthHandler(depthWorker, depths)
		copyWorker, copies := copywire.ProvideProjectCopyWorker(dbConn.DB, registry)
		handlers[workspacetask.Copy] = workspacetask.CopyHandler(copyWorker, copies)
		extractor := scriptwire.NewSourceExtractor()
		importWorker, imports := scriptwire.ProvideScriptImportWorkerWithObjects(dbConn.DB, registry, extractor)
		handlers[scripttask.Import] = scripttask.ImportHandler(importWorker, imports)
		transferWorker, transfers := mediawire.ProvideMediaTransferWorker(dbConn.DB, registry)
		handlers[mediatask.Transfer] = mediatask.TransferHandler(transferWorker, transfers)
		purgeWorker, purges := mediawire.NewRoutedMediaPurgeWorker(dbConn.DB, registry)
		if cfg.CanvasLifecycleOrigin != "" {
			lifecycle, err := canvaswire.NewLifecycleClient(cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken)
			if err != nil {
				return nil, err
			}
			context.AfterFunc(ctx, func() { _ = lifecycle.Close() })
			purgeWorker, purges = mediawire.NewIndependentCanvasMediaPurgeWorker(dbConn.DB, registry, lifecycle)
		}
		handlers[mediatask.Purge] = mediatask.PurgeHandler(purgeWorker, purges)
	default:
		return nil, fmt.Errorf("%w: worker queue %q", ErrRoleNotAvailable, queue)
	}
	return &taskruntime.Worker{Store: taskruntime.NewStore(dbConn.DB), Handlers: handlers, Concurrency: concurrency, Lease: 30 * time.Second, Poll: 250 * time.Millisecond}, nil
}

func provideKafka(ctx context.Context, cfg config.Config) (*kafkaconn.Connection, func(), error) {
	conn, err := kafkaconn.Open(cfg.KafkaBrokers)
	if err != nil {
		return nil, nil, fmt.Errorf("configure relay Kafka: %w", err)
	}
	probe, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := conn.Ping(probe); err != nil {
		conn.Close()
		return nil, nil, fmt.Errorf("connect relay Kafka: %w", err)
	}
	return conn, conn.Close, nil
}

func provideRelayRuntime(ctx context.Context, cfg config.Config, dbConn *db.Connection, kafkaConn *kafkaconn.Connection, redisConn *redisconn.Connection, _ *zap.Logger, _ trace.TracerProvider) (*relayRuntime, func(), error) {
	if err := redisConn.Ping(ctx); err != nil {
		return nil, nil, fmt.Errorf("connect relay Redis: %w", err)
	}
	processed := pginbox.NewStore(dbConn.DB)
	realtimeHandler := realtimewire.NewHandler(processed, redisrealtime.NewSink(redisConn.Client))
	notifications := identityapp.NewNotifications(pgidentity.NewNotificationStore(dbConn.DB), time.Now)
	realtimeConsumer, err := kafkainbox.NewConsumer(cfg.KafkaBrokers, realtimeConsumerGroup, realtimeHandler.Topics(),
		realtimewire.WithOperationNotifications(realtimeHandler, notifications))
	if err != nil {
		return nil, nil, fmt.Errorf("configure relay realtime consumer: %w", err)
	}
	auditConsumer, err := kafkainbox.NewConsumer(cfg.KafkaBrokers, auditConsumerGroup,
		[]string{"glowloom.audit.recorded"},
		auditevent.NewHandler(processed, auditapp.NewRecordedActionParser()))
	if err != nil {
		realtimeConsumer.Close()
		return nil, nil, fmt.Errorf("configure relay audit consumer: %w", err)
	}
	relay := outboxapp.NewRelay(pgoutboxrelay.NewStore(dbConn.DB), kafkaoutbox.NewPublisher(kafkaConn.Client))
	runtime := &relayRuntime{outbox: relay, realtime: realtimeConsumer, audit: auditConsumer}
	cleanupCanvas := func() {}
	if cfg.CanvasLifecycleOrigin != "" {
		lifecycle, err := canvaswire.NewLifecycleClient(cfg.CanvasLifecycleOrigin, cfg.CanvasServiceToken)
		if err != nil {
			auditConsumer.Close()
			realtimeConsumer.Close()
			return nil, nil, err
		}
		worker := workspaceapp.NewProjectProvisioningWorker(workspacewire.ProvideWorkspaceLifecycleStore(dbConn.DB), lifecycle)
		events := canvaswire.NewLifecycleEvents(workspaceevent.NewProjectProvisioningHandler(worker), lifecycle, processed)
		consumer, err := kafkainbox.NewConsumer(cfg.KafkaBrokers, "glowloom-canvas-lifecycle",
			[]string{workspaceapp.ProjectCanvasProvisionTopic, canvaswire.AuthorityInvalidationTopic, canvaswire.DocumentChangedTopic}, events)
		if err != nil {
			_ = lifecycle.Close()
			auditConsumer.Close()
			realtimeConsumer.Close()
			return nil, nil, err
		}
		runtime.canvas = consumer
		cleanupCanvas = func() {
			consumer.Close()
			_ = lifecycle.Close()
		}
	}
	stopStorageRuntime, err := startStorageRuntime(ctx, cfg, false, dbConn.DB)
	if err != nil {
		cleanupCanvas()
		auditConsumer.Close()
		realtimeConsumer.Close()
		return nil, nil, err
	}
	return runtime, func() {
		stopStorageRuntime()
		cleanupCanvas()
		auditConsumer.Close()
		realtimeConsumer.Close()
	}, nil
}
