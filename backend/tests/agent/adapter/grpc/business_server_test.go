package grpc_test

import (
	"context"
	"net"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	gogrpc "google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	agentgrpc "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/grpc"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

type stubSkillCatalog struct {
	records []domain.PublishedSkillRecord
}

func (s *stubSkillCatalog) ListPublishedCatalogSkills(_ context.Context, _ uuid.UUID, _ string) ([]domain.PublishedSkillRecord, error) {
	return s.records, nil
}

func (s *stubSkillCatalog) ReadSkill(_ context.Context, _ domain.Grant, _ uuid.UUID, _, _, _ string) (domain.SkillContent, error) {
	return domain.SkillContent{}, domain.ErrNotFound
}

func TestBusinessServerAuthAndListProjectSkills(t *testing.T) {
	token := strings.Repeat("b", 32)
	skillID := uuid.New()
	store := &stubSkillCatalog{
		records: []domain.PublishedSkillRecord{
			{
				SkillID:      skillID,
				Name:         "drama-scene-shots",
				Version:      "1.0.0",
				Description:  "拆成三张分镜",
				ResourceHash: strings.Repeat("a", 64),
				SourceKind:   "builtin",
				Enabled:      true,
				Body:         "---\nname: drama-scene-shots\ndescription: 拆成三张分镜\n---\nBody",
				Resources:    map[string][]byte{"references/guide.md": []byte("guide")},
				MetadataJSON: []byte(`{"title":"一场三镜","deliveryKind":"canvas-cards"}`),
			},
			{Name: "retired", Enabled: false, Body: "must stay private", ResourceHash: "private", Resources: map[string][]byte{"guide": []byte("private")}},
		},
	}

	lis, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	srv := agentgrpc.NewServer(store, token)
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)

	conn, err := gogrpc.NewClient(lis.Addr().String(), gogrpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })

	client := agentpb.NewAgentBusinessClient(conn)

	// Unauthenticated call is rejected.
	_, err = client.CheckHealth(context.Background(), &agentpb.HealthRequest{})
	require.Equal(t, codes.Unauthenticated, status.Code(err))

	// Wrong audience is rejected.
	badAudCtx := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		"authorization", "Bearer "+token,
		"x-agent-audience", "wrong-audience",
	))
	_, err = client.CheckHealth(badAudCtx, &agentpb.HealthRequest{})
	require.Equal(t, codes.PermissionDenied, status.Code(err))

	// Valid credentials succeed and return full Skill bundle.
	okCtx := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		"authorization", "Bearer "+token,
		"x-agent-audience", "agent-business",
	))
	health, err := client.CheckHealth(okCtx, &agentpb.HealthRequest{})
	require.NoError(t, err)
	require.Equal(t, "ok", health.GetStatus())

	resp, err := client.ListProjectSkills(okCtx, &agentpb.ListProjectSkillsRequest{
		Identity: &agentpb.Identity{ProjectId: uuid.NewString()},
	})
	require.NoError(t, err)
	require.Len(t, resp.GetSkills(), 2)
	require.Equal(t, "retired", resp.GetSkills()[1].GetName())
	require.False(t, resp.GetSkills()[1].GetEnabled())
	require.Empty(t, resp.GetSkills()[1].GetBody())
	require.Empty(t, resp.GetSkills()[1].GetResourceHash())
	require.Empty(t, resp.GetSkills()[1].GetResources())
	require.Equal(t, "drama-scene-shots", resp.GetSkills()[0].GetName())
	require.Equal(t, "一场三镜", resp.GetSkills()[0].GetTitle())
	require.Equal(t, "builtin", resp.GetSkills()[0].GetSourceKind())
	require.Contains(t, resp.GetSkills()[0].GetBody(), "drama-scene-shots")
	require.Equal(t, []byte("guide"), resp.GetSkills()[0].GetResources()["references/guide.md"])

	// Dispatch control plane returns Unavailable when not attached.
	_, err = client.ResolveDispatchPlan(okCtx, &agentpb.ResolveDispatchPlanRequest{
		ModelKey: "gpt-4o",
	})
	require.Equal(t, codes.Unavailable, status.Code(err))
}

type stubDispatchControl struct {
	resolveResp *agentpb.ResolveDispatchPlanResponse
	settleResp  *agentpb.SettleDispatchResponse
	lastResolve *agentpb.ResolveDispatchPlanRequest
	lastSettle  *agentpb.SettleDispatchRequest
}

func (s *stubDispatchControl) ResolveDispatchPlan(_ context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	s.lastResolve = req
	return s.resolveResp, nil
}

func (s *stubDispatchControl) SettleDispatch(_ context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error) {
	s.lastSettle = req
	return s.settleResp, nil
}

func TestBusinessServerDispatchControlPlane(t *testing.T) {
	token := strings.Repeat("c", 32)
	freezeID := uuid.NewString()
	releaseID := uuid.NewString()
	dispatchCtrl := &stubDispatchControl{
		resolveResp: &agentpb.ResolveDispatchPlanResponse{
			ModelReleaseId: releaseID,
			FreezeId:       freezeID,
			DeadlineMs:     120000,
			Candidates: []*agentpb.GatewayCandidateChannel{{
				ChannelId:         uuid.NewString(),
				ProviderId:        uuid.NewString(),
				Protocol:          "openai-chat",
				BaseUrl:           "https://api.openai.com/v1",
				UpstreamModelId:   "gpt-4o",
				ApiKey:            "sk-test-secret",
				CredentialVersion: "cred-1:key-1",
				PurchaseRevision:  "9007199254740993",
				Priority:          1,
				QuotaGroupId:      "openai-default",
				MaxConcurrency:    10,
				RpmLimit:          600,
				SupportsStreaming: true,
			}},
		},
		settleResp: &agentpb.SettleDispatchResponse{
			SettlementStatus: "settled",
			ReceiptId:        freezeID,
		},
	}

	lis, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	srv := agentgrpc.NewServer(&stubSkillCatalog{}, token, agentgrpc.WithDispatchControlPlane(dispatchCtrl))
	go func() { _ = srv.Serve(lis) }()
	t.Cleanup(srv.Stop)

	conn, err := gogrpc.NewClient(lis.Addr().String(), gogrpc.WithTransportCredentials(insecure.NewCredentials()))
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })

	client := agentpb.NewAgentBusinessClient(conn)
	ctx := metadata.NewOutgoingContext(context.Background(), metadata.Pairs(
		"authorization", "Bearer "+token,
		"x-agent-audience", "agent-business",
	))

	plan, err := client.ResolveDispatchPlan(ctx, &agentpb.ResolveDispatchPlanRequest{
		Identity: &agentpb.Identity{
			ActorId: uuid.NewString(),
			OrgId:   uuid.NewString(),
			ScopeId: uuid.NewString(),
		},
		DispatchId:     uuid.NewString(),
		IdempotencyKey: "idem-test-1",
		InputHash:      strings.Repeat("a", 64),
		ModelKey:       "gpt-4o",
		Capability:     "text",
	})
	require.NoError(t, err)
	require.Equal(t, releaseID, plan.GetModelReleaseId())
	require.Equal(t, freezeID, plan.GetFreezeId())
	require.Len(t, plan.GetCandidates(), 1)
	require.Equal(t, "openai-chat", plan.GetCandidates()[0].GetProtocol())
	require.Equal(t, "gpt-4o", dispatchCtrl.lastResolve.GetModelKey())

	settled, err := client.SettleDispatch(ctx, &agentpb.SettleDispatchRequest{
		FreezeId: freezeID,
		Status:   "succeeded",
		Usage: &agentpb.GatewayNormalizedUsage{
			InputTokens:  100,
			OutputTokens: 50,
			TotalTokens:  150,
			Source:       "provider_usage",
		},
	})
	require.NoError(t, err)
	require.Equal(t, "settled", settled.GetSettlementStatus())
	require.Equal(t, freezeID, settled.GetReceiptId())
	require.Equal(t, int64(100), dispatchCtrl.lastSettle.GetUsage().GetInputTokens())
}
