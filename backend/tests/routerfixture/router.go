// Package routerfixture assembles local database integration tests.
package routerfixture

import (
	"context"
	"os"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/yjsruntime"

	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"

	"github.com/gin-gonic/gin"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/identityruntime"
	bibleapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	canvashttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/http"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

type fixture struct{}

func (fixture) Register(socketLifetime context.Context, database *gorm.DB, cfg config.Config, auth *identityhttp.EmailAuthHandler, socketRoutes, identityProtected, protected *gin.RouterGroup) (func(uuid.UUID), canvasapp.AssetCreationStore) {
	live := canvaslive.NewHandler(canvaswire.SocketAuthority(database, auth), cfg.PublicOrigin)
	notifyCanvas := live.Notify
	creator := pgcanvas.NewAssetCreationStore(database, AssetCreationAuthority)
	canvasStore := workspaceCanvasStore(database)
	rooms, err := canvaslive.NewRoomRouter(socketLifetime, canvasStore, cfg.CanvasRoomID, cfg.CanvasRoomPeers)
	if err != nil {
		panic(err)
	}
	live.WithRooms(rooms)
	documentsHandler := canvashttp.NewHandler(canvasapp.NewService(canvasStore)).WithNotification(notifyCanvas)
	if cfg.CanvasRuntimeURL != "" && len(cfg.CanvasRuntimeToken) >= 32 {
		runtime := yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken)
		if endpoint := os.Getenv("GLOWLOOM_BROWSER_QA_RUNTIME_ADDR"); endpoint != "" {
			runtime.WithCollaborationAddress(endpoint)
		}
		live.WithHocuspocus(runtime).WithYjs(canvasapp.NewYjsService(canvasStore, runtime))
	}
	live.Register(socketLifetime, socketRoutes)
	documentsHandler.RegisterLocation(identityProtected)
	documentsHandler.Register(protected)
	canvashttp.NewAssistantHandler(canvasapp.NewAssistant(pgcanvas.NewAssistantStore(database, mediawire.NewCanvasProjectAccess))).Register(protected)

	return notifyCanvas, creator
}
func (fixture) Role(tx *gorm.DB, cfg config.Config) bibleapp.LibraryRoleCanvas {
	return biblewire.NewLibraryRoleCanvas(tx, workspaceCanvasMedia, yjsruntime.New(cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken))
}
func workspaceCanvasMedia(tx *gorm.DB) canvasapp.MediaReader {
	return mediawire.LegacyAssetReader(mediaapp.NewAssetQuery(pgmedia.NewScopedStore(tx, mediawire.NewMediaScopeAccess)))
}

func workspaceCanvasStore(database *gorm.DB) *pgcanvas.Store {
	return pgcanvas.NewScopedStore(database, workspaceCanvasMedia, mediawire.NewCanvasProjectAccess).
		WithDraftSources(promptwire.DraftSources(subjectwire.NewPromptSources))
}

// NewBusinessRouter assembles integration routes.
func NewBusinessRouter(logger *zap.Logger, ready app.ReadyCheck, tp trace.TracerProvider, cfg config.Config, database *gorm.DB, storage *objectstorage.Registry, sessions identityruntime.SessionDependencies, lifetime ...context.Context) (*gin.Engine, error) {
	if cfg.CanvasLifecycleOrigin != "" {
		return app.NewBusinessRouter(logger, ready, tp, cfg, database, storage, sessions, lifetime...)
	}
	return app.NewFixtureRouter(fixture{}, logger, ready, tp, cfg, database, storage, sessions, lifetime...)
}
