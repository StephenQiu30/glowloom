package workspace_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gd "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestConversationDispatchUsesAdmittedRunWithoutHTTPSession(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	admin := gp.New(db, actor, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error { return nil })
	price := gd.Price{Input: 1000, Output: 1000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	model := gd.Model{ID: uuid.New(), Name: "conversation-" + project.String(), Protocol: "chat", Capability: "text.generate", MaxInput: 2048, MaxOutput: 512, Price: price, PurchaseCap: 10000}
	route := gd.Route{ID: uuid.New(), Group: project.String(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Protocol: model.Protocol, BaseURL: "https://example.com/v1", UpstreamModel: "fixture", Purchase: price}
	require.NoError(t, admin.PublishModel(ctx, model))
	require.NoError(t, admin.PublishRoute(ctx, route, []byte("fixture"), "fixture", 8, 300))
	require.NoError(t, admin.Grant(ctx, actor.ScopeID, project.String(), 100))

	run := uuid.New()
	binding, err := json.Marshal(agent.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project})
	require.NoError(t, err)
	selection, err := json.Marshal(map[string]any{"model_key": model.Name, "release_id": model.ID, "max_tokens": 64})
	require.NoError(t, err)
	lifecycleFixtureSQL(t, db, `INSERT INTO agent_business.run_authorization
 (root_run_id,session_id,submission_id,request_id,content_hash,scope,model_selection,budget_micros)
 VALUES(?,?,?,?,?,?::jsonb,?::jsonb,?)`, run, uuid.New(), uuid.New(), uuid.New(), strings.Repeat("b", 64), string(binding), string(selection), 1_000_000)
	control := (&aigateway.Runtime{DB: db, Provider: aigateway.NewAgentGatewayProvider(nil, dispatchFixtureKeys{}, nil)}).DispatchControlPlane()
	request := &agentpb.ResolveDispatchPlanRequest{
		Identity: &agentpb.Identity{ActorId: actor.ID.String(), OrgId: actor.OrgID.String(), ScopeId: actor.ScopeID.String(), ProjectId: project.String()},
		RunId:    run.String(), DispatchId: uuid.NewString(), IdempotencyKey: uuid.NewString(), InputHash: strings.Repeat("a", 64),
		ModelKey: model.Name, Capability: "text", MaxOutputTokens: 128,
	}
	// Check the mandatory input bounds before testing the run and scope.
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.InvalidArgument, status.Code(err))
	request.InputBytes, request.Stream = new(int64(48)), new(false)
	request.HasMedia, request.UsesTools = new(false), new(false)
	// A text run never authorizes a secondary embedding request.
	request.Capability = "embedding"
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	request.Capability = "text"
	request.RunId = uuid.NewString()
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	request.RunId = run.String()
	request.ModelKey = "unapproved-model"
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	request.ModelKey = model.Name
	plan, err := control.ResolveDispatchPlan(ctx, request)
	require.NoError(t, err)
	require.Equal(t, model.ID.String(), plan.GetModelReleaseId())
	require.EqualValues(t, 64, plan.GetMaxOutputTokens())
	require.Len(t, plan.GetCandidates(), 1)
	require.Equal(t, request.DispatchId, plan.GetFreezeId())
	// A replay cannot authorize a second provider call or reserve more credit.
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.FailedPrecondition, status.Code(err))
	var freezes int
	require.NoError(t, db.Raw(`SELECT count(*) FROM ai.money_event WHERE scope_id=? AND request_id=? AND kind='freeze'`, actor.ScopeID, plan.GetFreezeId()).Row().Scan(&freezes))
	require.Equal(t, 1, freezes)
	lifecycleFixtureSQL(t, db, "UPDATE agent_business.run_authorization SET barrier=true WHERE root_run_id=?", run)
	_, err = control.ResolveDispatchPlan(ctx, request)
	require.Equal(t, codes.PermissionDenied, status.Code(err))
}

type dispatchFixtureKeys struct{}

func (dispatchFixtureKeys) Open(string, uuid.UUID, uuid.UUID, []byte) ([]byte, error) {
	return []byte(`{"api_key":"fixture"}`), nil
}
