package app

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"
	"google.golang.org/grpc"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
	kafkaoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/kafka"
	pgoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/postgres"
)

type canvasServiceAuthority interface {
	canvaswire.GrantResolver
	AuthorizeSocket(context.Context, *http.Request, uuid.UUID, uuid.UUID, string) (identity.Principal, bool, error)
}

func workspaceCanvasMedia(tx *gorm.DB) canvasapp.MediaReader {
	return mediawire.LegacyAssetReader(mediaapp.NewAssetQuery(pgmedia.NewScopedStore(tx, mediawire.NewMediaScopeAccess)))
}

func workspaceCanvasStore(database *gorm.DB) *pgcanvas.Store {
	return pgcanvas.NewScopedStore(database, workspaceCanvasMedia, mediawire.NewCanvasProjectAccess).
		WithDraftSources(promptwire.DraftSources(subjectwire.NewPromptSources)).WithCanvasUsage(canvaswire.NewInformationUsage)
}

// NewCanvasServiceRouter owns the MCP and realtime connections in a separate
// process. The pre-cutover slice uses the transactional workspace store.
func NewCanvasServiceRouter(ctx context.Context, database *gorm.DB, origin string, authority canvasServiceAuthority, runtime canvasapp.YjsCommandRuntime) *gin.Engine {
	router := canvasHTTPRouter(database, origin)
	live := canvaslive.NewHandler(authority.AuthorizeSocket, origin).WithYjs(canvasapp.NewYjsService(workspaceCanvasStore(database), runtime))
	live.Register(ctx, router.Group("/api"))
	boundary := agentwire.NewCanvasBoundary(database).WithCanvasRuntime(runtime).WithCanvasNotification(live.Notify)
	mcp := agenthttp.NewCanvasServiceMCP(boundary.CanvasMCPTools(), authority.ResolveCanvasGrant, boundary.AtomicCanvasTool)
	router.Any("/internal/canvas-mcp", gin.WrapH(mcp))
	return router
}

func NewIndependentCanvasRouter(ctx context.Context, database *gorm.DB, origin string, authority *canvaswire.AuthorityClient, runtime canvasapp.YjsCommandRuntime) *gin.Engine {
	router := canvasHTTPRouter(database, origin)
	store := pgcanvas.NewIndependentStore(database, nil)
	live := canvaswire.NewIndependentLive(origin, store, runtime, authority)
	api := router.Group("/api")
	live.Register(ctx, api)
	canvaswire.RegisterIndependentLocation(api, origin, store, authority)
	canvaswire.RegisterIndependentDocuments(api, database, origin, store, authority, live.Notify)
	router.Any("/internal/canvas-mcp", gin.WrapH(agentwire.NewIndependentCanvasMCP(database, authority, runtime, live.Notify)))
	return router
}

func canvasHTTPRouter(database *gorm.DB, origin string) *gin.Engine {
	router := gin.New()
	router.Use(httpapi.Middleware(origin))
	router.GET("/healthz", func(c *gin.Context) {
		pool, err := database.DB()
		if err != nil || pool.PingContext(c.Request.Context()) != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		c.Status(http.StatusOK)
	})
	return router
}

func RunCanvas(ctx context.Context, cfg config.Config, logger *zap.Logger) error {
	if cfg.Env != "local" {
		return fmt.Errorf("Canvas preview is restricted to local environments")
	}
	if cfg.CanvasRuntimeURL == "" || len(cfg.CanvasRuntimeToken) < 32 || cfg.CanvasRuntimeToken == cfg.CanvasAuthorityToken {
		return fmt.Errorf("Canvas requires an independently authenticated Yjs runtime")
	}
	if len(cfg.CanvasServiceToken) < 32 || cfg.CanvasServiceToken == cfg.CanvasAuthorityToken || cfg.CanvasServiceToken == cfg.CanvasRuntimeToken ||
		cfg.CanvasServiceToken == cfg.AgentBusinessToken || cfg.CanvasServiceToken == cfg.AgentServiceToken {
		return fmt.Errorf("Canvas lifecycle requires an independent service credential")
	}
	if err := config.ValidatePublicOrigin(cfg.PublicOrigin, cfg.Env); err != nil {
		return err
	}
	authority, err := canvaswire.NewAuthorityClient(cfg.CanvasAuthorityOrigin, cfg.CanvasAuthorityToken)
	if err != nil {
		return err
	}
	defer authority.Close()
	if cfg.CanvasDBDSN == "" {
		return fmt.Errorf("GLOWLOOM_CANVAS_DB_DSN is required")
	}
	connection, err := db.Open(ctx, cfg.CanvasDBDSN, noop.NewTracerProvider())
	if err != nil {
		return fmt.Errorf("open Canvas database: %w", err)
	}
	defer connection.Close()
	var ownership struct {
		IndependentSchema bool
		RestrictedLogin   bool
	}
	if err := connection.DB.WithContext(ctx).Raw(`SELECT to_regclass('canvas.project_registration') IS NOT NULL
AND to_regclass('canvas.mcp_call_receipt') IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM pg_namespace WHERE nspname IN ('workspace','identity','media','agent_business')
) AS independent_schema,
 EXISTS(SELECT 1 FROM pg_roles WHERE rolname='glowloom_canvas' AND pg_has_role(current_user,oid,'USAGE'))
 AND NOT EXISTS(
  SELECT 1 FROM pg_roles WHERE pg_has_role(session_user,oid,'MEMBER')
  AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
   OR rolname IN ('glowloom_app','glowloom_identity','glowloom_creation','glowloom_media','glowloom_execution',
    'glowloom_agent','pg_read_all_data','pg_write_all_data'))
 ) AS restricted_login`).Scan(&ownership).Error; err != nil {
		return fmt.Errorf("check Canvas database ownership: %w", err)
	}
	if !ownership.IndependentSchema {
		return fmt.Errorf("GLOWLOOM_CANVAS_DB_DSN must use the independent Canvas schema")
	}
	if !ownership.RestrictedLogin {
		return fmt.Errorf("GLOWLOOM_CANVAS_DB_DSN requires a dedicated restricted Canvas login")
	}
	addr := cfg.CanvasHTTPAddr
	if addr == "" {
		addr = "127.0.0.1:4410"
	}
	grpcAddr := cfg.CanvasGRPCAddr
	if grpcAddr == "" {
		grpcAddr = "127.0.0.1:4411"
	}
	links, err := (&net.ListenConfig{}).Listen(ctx, "tcp", grpcAddr)
	if err != nil {
		return fmt.Errorf("listen Canvas lifecycle: %w", err)
	}
	defer links.Close()
	grpcServer := grpc.NewServer(grpc.MaxRecvMsgSize(64<<10), grpc.MaxSendMsgSize(64<<10))
	canvaspb.RegisterCanvasLifecycleServer(grpcServer, canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(connection.DB), cfg.CanvasServiceToken))
	defer grpcServer.Stop()
	server := &http.Server{Addr: addr, Handler: NewIndependentCanvasRouter(ctx, connection.DB, cfg.PublicOrigin, authority, yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken)), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute}
	defer server.Close()
	result := make(chan error, 3)
	if cfg.KafkaBrokers != "" {
		broker, err := kafkaconn.Open(cfg.KafkaBrokers)
		if err != nil {
			return fmt.Errorf("configure Canvas outbox broker: %w", err)
		}
		defer broker.Close()
		relayCtx, cancelRelay := context.WithCancel(ctx)
		finished := make(chan struct{})
		defer func() {
			cancelRelay()
			<-finished
		}()
		relay := outbox.NewRelay(pgoutbox.NewStore(connection.DB), kafkaoutbox.NewPublisher(broker.Client))
		go func() {
			defer close(finished)
			if err := relay.Run(relayCtx); err != nil {
				result <- fmt.Errorf("publish Canvas outbox: %w", err)
			}
		}()
	}
	go func() { result <- grpcServer.Serve(links) }()
	go func() { result <- server.ListenAndServe() }()
	logger.Info("Canvas service listening", zap.String("addr", addr), zap.String("lifecycle", links.Addr().String()))
	select {
	case err := <-result:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		stop, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownTimeout)
		defer cancel()
		return server.Shutdown(stop)
	}
}
