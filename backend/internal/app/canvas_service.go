package app

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel/trace/noop"
	"go.uber.org/zap"
	"google.golang.org/grpc"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
	kafkaoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/kafka"
	pgoutbox "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox/postgres"
)

// NewIndependentCanvasRouter registers independent Canvas HTTP, live editing, and MCP routes.
func NewIndependentCanvasRouter(ctx context.Context, database *gorm.DB, origin string, authority *canvaswire.AuthorityClient, runtime canvaswire.LiveRuntime) *gin.Engine {
	router, _, _ := independentRouter(ctx, database, origin, authority, runtime, nil)
	return router
}
func independentRouter(ctx context.Context, database *gorm.DB, origin string, authority *canvaswire.AuthorityClient, runtime canvaswire.LiveRuntime, rooms *canvaslive.RoomRouter) (*gin.Engine, func(uuid.UUID), func()) {
	router := canvasHTTPRouter(database, origin)
	store := pgcanvas.NewIndependentStore(database, nil)
	live := canvaswire.NewIndependentLive(origin, store, runtime, authority).WithRooms(rooms)
	api := router.Group("/api")
	live.Register(ctx, api)
	canvaswire.RegisterIndependentLocation(api, origin, store, authority)
	canvaswire.RegisterIndependentDocuments(api, database, origin, store, authority, live.Notify)
	router.Any("/internal/canvas-mcp", gin.WrapH(agentwire.NewIndependentCanvasMCP(database, authority, runtime, live.Notify)))
	canvasAgent := gin.WrapH(agentwire.NewCanvasImageAgent(database, authority))
	router.GET(agenthttp.CanvasAgentCardPath, canvasAgent)
	router.Any(agenthttp.CanvasAgentPath+"/*path", canvasAgent)
	return router, live.Notify, live.NotifyAll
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

// RunCanvas starts the standalone Canvas service and manages its shutdown.
func RunCanvas(ctx context.Context, cfg config.Config, logger *zap.Logger) error {
	if cfg.Env != "local" {
		gin.SetMode(gin.ReleaseMode)
	}
	if cfg.CanvasRuntimeURL == "" || len(cfg.CanvasRuntimeToken) < 32 || cfg.CanvasRuntimeToken == cfg.CanvasAuthorityToken {
		return fmt.Errorf("canvas requires an independently authenticated Yjs runtime")
	}
	if len(cfg.CanvasServiceToken) < 32 || cfg.CanvasServiceToken == cfg.CanvasAuthorityToken || cfg.CanvasServiceToken == cfg.CanvasRuntimeToken ||
		cfg.CanvasServiceToken == cfg.AgentBusinessToken || cfg.CanvasServiceToken == cfg.AgentServiceToken {
		return fmt.Errorf("canvas lifecycle requires an independent service credential")
	}
	if err := config.ValidatePublicOrigin(cfg.PublicOrigin, cfg.Env); err != nil {
		return err
	}
	closeResource := func(name string, release func() error) {
		if err := release(); err != nil && !errors.Is(err, net.ErrClosed) {
			logger.Warn("close Canvas resource", zap.String("resource", name), zap.Error(err))
		}
	}
	authority, err := canvaswire.NewAuthorityClient(cfg.CanvasAuthorityOrigin, cfg.CanvasAuthorityToken)
	if err != nil {
		return err
	}
	defer closeResource("authority connection", authority.Close)
	if cfg.CanvasDBDSN == "" {
		return fmt.Errorf("GLOWLOOM_CANVAS_DB_DSN is required")
	}
	connection, err := db.Open(ctx, cfg.CanvasDBDSN, noop.NewTracerProvider())
	if err != nil {
		return fmt.Errorf("open Canvas database: %w", err)
	}
	defer closeResource("database connection", connection.Close)
	independentSchema, restrictedLogin, err := checkCanvasDatabaseOwnership(ctx, connection.DB)
	if err != nil {
		return fmt.Errorf("check Canvas database ownership: %w", err)
	}
	if !independentSchema {
		return fmt.Errorf("GLOWLOOM_CANVAS_DB_DSN must use the independent Canvas schema")
	}
	if !restrictedLogin {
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
	defer closeResource("lifecycle listener", links.Close)
	grpcServer := grpc.NewServer(
		grpc.MaxRecvMsgSize(16<<20),
		grpc.MaxSendMsgSize(36<<20),
		canvaswire.InternalKeepalive(),
	)
	runtime := yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken)
	if cfg.CanvasCollaborationAddr != "" {
		runtime.WithCollaborationAddress(cfg.CanvasCollaborationAddr)
	}
	defer closeResource("collaboration runtime connection", runtime.Close)
	roomStore := pgcanvas.NewIndependentStore(connection.DB, nil)
	rooms, err := canvaslive.NewRoomRouter(ctx, roomStore, cfg.CanvasRoomID, cfg.CanvasRoomPeers)
	if err != nil {
		return err
	}
	if rooms != nil {
		if err := roomStore.CheckRoomAccess(ctx); err != nil {
			return fmt.Errorf("check Canvas room routing schema: %w", err)
		}
	}
	router, notify, notifyAll := independentRouter(ctx, connection.DB, cfg.PublicOrigin, authority, runtime, rooms)
	canvaspb.RegisterCanvasLifecycleServer(grpcServer, canvaswire.NewLifecycleServer(pgcanvas.NewServiceLifecycle(connection.DB), cfg.CanvasServiceToken).WithMutations(connection.DB, runtime).WithNotifications(notify).WithAuthorityInvalidationNotify(notifyAll))
	defer grpcServer.Stop()
	// WebSocket and Streamable HTTP MCP endpoints manage per-operation timeouts
	// explicitly; avoid global ReadTimeout/WriteTimeout deadlines killing active
	// sockets or large snapshot transfers.
	server := &http.Server{Addr: addr, Handler: router, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute}
	defer closeResource("HTTP server", server.Close)
	result := make(chan error, 3)
	if cfg.KafkaBrokers != "" {
		broker, err := kafkaconn.Open(cfg.KafkaBrokers)
		if err != nil {
			return fmt.Errorf("configure Canvas outbox broker: %w", err)
		}
		defer broker.Close()
		relayCtx, cancelRelay := context.WithCancel(ctx)
		outboxFinished := make(chan struct{})
		liveRelayFinished := make(chan struct{})
		defer func() {
			cancelRelay()
			<-outboxFinished
			<-liveRelayFinished
		}()
		relay := outbox.NewRelay(pgoutbox.NewStore(connection.DB), kafkaoutbox.NewPublisher(broker.Client))
		go func() {
			defer close(outboxFinished)
			backoff := time.Second
			for relayCtx.Err() == nil {
				if err := relay.Run(relayCtx); err != nil {
					if relayCtx.Err() != nil {
						return
					}
					logger.Warn("Canvas outbox relay interrupted; retrying without closing live sockets", zap.Error(err), zap.Duration("retry_in", backoff))
					timer := time.NewTimer(backoff)
					select {
					case <-relayCtx.Done():
						timer.Stop()
						return
					case <-timer.C:
					}
					backoff = min(backoff*2, 30*time.Second)
					continue
				}
				return
			}
		}()
		go func() {
			defer close(liveRelayFinished)
			var invalidate func()
			if rooms != nil {
				invalidate = notifyAll
			}
			canvaswire.RunCollaborationRelay(relayCtx, cfg.KafkaBrokers, notify, invalidate, logger)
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
		grpcDone := make(chan struct{})
		go func() {
			defer close(grpcDone)
			grpcServer.GracefulStop()
		}()
		httpErr := server.Shutdown(stop)
		select {
		case <-grpcDone:
		case <-stop.Done():
			grpcServer.Stop()
		}
		return httpErr
	}
}

func checkCanvasDatabaseOwnership(ctx context.Context, database *gorm.DB) (bool, bool, error) {
	conn := database.WithContext(ctx)
	var canvasTables int64
	if err := conn.Table("pg_class AS c").
		Joins("JOIN pg_namespace AS n ON n.oid = c.relnamespace").
		Where("n.nspname = ? AND c.relname IN ?", "canvas", []string{"project_registration", "mcp_call_receipt"}).
		Count(&canvasTables).Error; err != nil {
		return false, false, err
	}
	var sharedSchemas int64
	if err := conn.Table("pg_namespace").
		Where("nspname IN ?", []string{"workspace", "identity", "media", "agent_business"}).
		Count(&sharedSchemas).Error; err != nil {
		return false, false, err
	}
	var hasCanvasRole int64
	if err := conn.Table("pg_roles").
		Where("rolname = ? AND pg_has_role(current_user, oid, 'USAGE')", "glowloom_canvas").
		Count(&hasCanvasRole).Error; err != nil {
		return false, false, err
	}
	var forbiddenRoles int64
	if err := conn.Table("pg_roles").
		Where("pg_has_role(session_user, oid, 'MEMBER') AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolname IN ?)",
			[]string{"glowloom_app", "glowloom_identity", "glowloom_creation", "glowloom_media", "glowloom_execution", "glowloom_agent", "pg_read_all_data", "pg_write_all_data"}).
		Count(&forbiddenRoles).Error; err != nil {
		return false, false, err
	}
	return canvasTables == 2 && sharedSchemas == 0, hasCanvasRole > 0 && forbiddenRoles == 0, nil
}
