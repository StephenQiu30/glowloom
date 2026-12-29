package app

import (
	"context"
	"fmt"
	"net"
	"sync"

	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"go.uber.org/zap"
	gogrpc "google.golang.org/grpc"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	agentapp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

// AgentBoundaryOptions contains only current process boundary configuration.
type AgentBoundaryOptions struct {
	SearchCache                                           *redis.Client
	SearchKey, SearchScopes                               string
	Definitions                                           *bible.Service
	Gateway                                               *aigateway.Runtime
	SourceObjects                                         script.PrivateObjects
	Origin, ServiceToken, BusinessToken, BusinessGRPCAddr string
	GatewayBusinessToken                                  string
	Model                                                 agentapp.ModelCapability
	ModelRecover                                          agentapp.RecoverCapability
	CanvasRuntime                                         canvas.YjsCommandRuntime
	CanvasNotify                                          func(uuid.UUID)
	CanvasBindings                                        agentwire.CanvasBindingReader
	CanvasAuthorityToken                                  string
	CanvasAuthority                                       func(agentwireCanvasGrants) canvaspb.CanvasAuthorityServer
	MediaObjects                                          media.ObjectReader
	DocumentExtractor                                     script.SourceExtractor
}

type agentwireCanvasGrants interface {
	ResolveCanvasGrant(context.Context, uuid.UUID) (agentdomain.Grant, error)
}

// registerAgentBoundary installs the routes and returns the control delivery loop
// when the Agent runtime is configured. The API role owns the loop's lifetime.
func registerAgentBoundary(ctx context.Context, router *gin.Engine, api, protected *gin.RouterGroup, database *gorm.DB, options AgentBoundaryOptions, logger *zap.Logger) (func(context.Context), error) {
	configured := options.Origin != "" || options.ServiceToken != "" || options.BusinessToken != ""
	if configured && (options.Origin == "" || len(options.ServiceToken) < 32 || len(options.BusinessToken) < 32 || options.ServiceToken == options.BusinessToken) {
		return nil, fmt.Errorf("agent boundary requires origin and independent direction credentials")
	}
	boundary := agentwire.NewBoundary(database, options.Model).WithPublicSearch(options.SearchKey, options.SearchScopes).WithSearchCache(options.SearchCache)
	boundary.WithGateway(options.Gateway)
	boundary.WithProjectDefinitions(options.Definitions)
	boundary.WithDocumentExtractor(options.DocumentExtractor)
	boundary.Capabilities.ModelRecover = options.ModelRecover
	if options.SourceObjects != nil {
		boundary.WithSourceObjects(options.SourceObjects)
	}
	if options.MediaObjects != nil {
		boundary.WithMediaObjects(options.MediaObjects)
	}
	if options.CanvasRuntime != nil {
		boundary.WithCanvasRuntime(options.CanvasRuntime).WithCanvasNotification(options.CanvasNotify)
	}
	var runtime *runtimeclient.RuntimeClient
	if options.Origin != "" && options.ServiceToken != "" {
		var err error
		runtime, err = runtimeclient.New(options.Origin, options.ServiceToken)
		if err != nil {
			return nil, err
		}
	}
	var client agenthttp.Runtime
	if runtime != nil {
		client = runtime
	}
	var quotes agentapp.QuoteReader
	if runtime != nil {
		quotes = runtime
	}
	boundary.WithCanvasBindings(options.CanvasBindings)
	directCreation := aigateway.Creation{Runtime: options.Gateway, CanvasBindings: options.CanvasBindings, DirectAdmission: runtime}
	if options.Gateway != nil {
		directCreation.RegisterCreation(protected)
	}
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, client).WithTurnarounds(boundary).WithProducts(boundary).WithEpisodeProduction(boundary).WithSceneTimeline(boundary.SceneTimeline).WithAssetDrafts(boundary.AssetDraft).WithShotDrafts(boundary).WithShotFields(boundary.ShotFieldDecision).WithProjectMemory(boundary.ActiveProjectMemory).WithProjectEvidenceVersion(boundary.ActiveProjectEvidenceVersion).WithRunEvidence(boundary.RunEvidenceCurrent).WithCanvasAccess(boundary.CheckCanvas).WithPrivateCanvas(boundary.CreatePersonalCanvas).WithControlStatus(boundary.Store).WithConversationInputs(boundary.ConversationInputs(quotes)).WithHistoryProjects(boundary.HistoryProjects).WithConversationHistory(boundary.ConversationHistory(), boundary.Store).WithConversationOperation(boundary.ConversationOperation).WithConversationSettlement(boundary.ConversationOperationsSettled).Register(protected)
	business := boundary.BusinessHandler(options.BusinessToken).WithCatalogSkills(boundary.Store)
	if options.Gateway != nil {
		business.WithDispatchControlPlane(options.Gateway.DispatchControlPlane()).WithGatewayCredential(options.GatewayBusinessToken)
		business.WithDirectCreation(directCreation.ExecuteDirectCreation)
	}
	if options.CanvasAuthority != nil {
		if options.BusinessGRPCAddr == "" || len(options.CanvasAuthorityToken) < 32 || options.CanvasAuthorityToken == options.BusinessToken || options.CanvasAuthorityToken == options.ServiceToken {
			return nil, fmt.Errorf("canvas authority requires the internal gRPC listener and independent credentials")
		}
		business.WithCanvasGrantIssuer(boundary.IssueCanvasGrant)
	}
	business.Register(router)
	var builtinSkills func(context.Context, uuid.UUID) ([]agentdomain.SkillVersion, error)
	if runtime != nil {
		builtinSkills = runtime.ListBuiltinSkills
	}
	workspacehttp.RegisterProducts(protected, agentwire.Products(database))
	agenthttp.RegisterReminderSettings(protected, boundary.Store)
	agenthttp.RegisterSkillManagement(protected, boundary.Store, builtinSkills)
	agenthttp.RegisterSkillCatalog(api, boundary.Store, builtinSkills)
	agenthttp.RegisterAdminGovernance(protected, options.Origin, options.ServiceToken, boundary.Store)
	var canvasAuthorityLis net.Listener
	if options.CanvasAuthority != nil && options.BusinessGRPCAddr != "" {
		var err error
		canvasAuthorityLis, err = (&net.ListenConfig{}).Listen(ctx, "tcp", options.BusinessGRPCAddr)
		if err != nil {
			return nil, fmt.Errorf("listen canvas authority grpc %s: %w", options.BusinessGRPCAddr, err)
		}
	}
	if runtime == nil && canvasAuthorityLis == nil {
		return nil, nil
	}
	return func(ctx context.Context) {
		var wg sync.WaitGroup
		if runtime != nil {
			wg.Add(1)
			go func() {
				defer wg.Done()
				runtime.DeliverControls(ctx, boundary.Store, func(err error) {
					if logger != nil {
						logger.Warn("Agent control delivery pending", zap.Error(err))
					}
				})
			}()
		}
		if canvasAuthorityLis != nil {
			grpcSrv := gogrpc.NewServer(canvaswire.InternalKeepalive())
			canvaspb.RegisterCanvasAuthorityServer(grpcSrv, options.CanvasAuthority(boundary.Store))
			wg.Add(1)
			go func() {
				defer wg.Done()
				if logger != nil {
					logger.Info("canvas authority gRPC listening", zap.String("addr", canvasAuthorityLis.Addr().String()))
				}
				if err := grpcSrv.Serve(canvasAuthorityLis); err != nil && logger != nil {
					logger.Warn("canvas authority gRPC stopped", zap.Error(err))
				}
			}()
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-ctx.Done()
				grpcSrv.GracefulStop()
			}()
		}
		wg.Wait()
	}, nil
}

// ConfigureAgentBoundaryModel composes the credential-bearing Go model exit.
func ConfigureAgentBoundaryModel(database *gorm.DB, cfg config.Config) (agentapp.ModelCapability, agentapp.RecoverCapability, error) {
	return agentwire.ConfigureModelGateway(database, cfg)
}
