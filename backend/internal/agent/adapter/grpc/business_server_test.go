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
	require.Len(t, resp.GetSkills(), 1)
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
	resolveResp       *agentpb.ResolveDispatchPlanResponse
	settleResp        *agentpb.SettleDispatchResponse
	lastResolve       *agentpb.ResolveDispatchPlanRequest
	lastSettle        *agentpb.SettleDispatchRequest
	lastProjectPlan   *agentpb.ProjectEvidenceEmbeddingPlanRequest
	lastProjectSettle *agentpb.ProjectEvidenceEmbeddingSettleRequest
}

func (s *stubDispatchControl) ResolveDispatchPlan(_ context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	s.lastResolve = req
	return s.resolveResp, nil
}

func (s *stubDispatchControl) SettleDispatch(_ context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error) {
	s.lastSettle = req
	return s.settleResp, nil
}

func (*stubDispatchControl) GetProjectEvidenceIndexContext(_ context.Context, _ *agentpb.ProjectEvidenceIndexContextRequest) (*agentpb.ProjectEvidenceIndexContextResponse, error) {
	return &agentpb.ProjectEvidenceIndexContextResponse{
		Ready: true, Generation: uuid.NewString(), ModelReleaseId: uuid.NewString(),
		ModelKey: "embedding-model", Profile: "fixture-profile", EmbeddingDimensions: 2,
	}, nil
}

func (*stubDispatchControl) ReadProjectEvidenceIndexBatch(_ context.Context, req *agentpb.ReadProjectEvidenceIndexBatchRequest) (*agentpb.ReadProjectEvidenceIndexBatchResponse, error) {
	return &agentpb.ReadProjectEvidenceIndexBatchResponse{Generation: req.GetGeneration()}, nil
}

func (s *stubDispatchControl) ResolveProjectEvidenceEmbeddingPlan(_ context.Context, req *agentpb.ProjectEvidenceEmbeddingPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	s.lastProjectPlan = req
	return s.resolveResp, nil
}

func (s *stubDispatchControl) SettleProjectEvidenceEmbedding(_ context.Context, req *agentpb.ProjectEvidenceEmbeddingSettleRequest) (*agentpb.SettleDispatchResponse, error) {
	s.lastProjectSettle = req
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
				PricingVersionId:  "route-1:v1",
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

	projectPlanRequest := &agentpb.ProjectEvidenceEmbeddingPlanRequest{
		Identity:   &agentpb.Identity{ActorId: uuid.NewString(), OrgId: uuid.NewString(), ScopeId: uuid.NewString(), ProjectId: uuid.NewString()},
		DispatchId: uuid.NewString(), IdempotencyKey: "rag-project-embedding", ModelKey: "embedding-model",
		ModelReleaseId: releaseID, Generation: uuid.NewString(), Purpose: "query", Profile: "fixture-profile", Text: "query text",
	}
	projectPlan, err := client.ResolveProjectEvidenceEmbeddingPlan(ctx, projectPlanRequest)
	require.NoError(t, err)
	require.Equal(t, releaseID, projectPlan.GetModelReleaseId())
	require.Equal(t, projectPlanRequest.GetIdempotencyKey(), dispatchCtrl.lastProjectPlan.GetIdempotencyKey())
	require.Equal(t, projectPlanRequest.GetIdentity().GetProjectId(), dispatchCtrl.lastProjectPlan.GetIdentity().GetProjectId())

	projectSettleRequest := &agentpb.ProjectEvidenceEmbeddingSettleRequest{
		Identity: projectPlanRequest.Identity, DispatchId: projectPlanRequest.DispatchId,
		AttemptId: uuid.NewString(), FreezeId: freezeID, Status: "succeeded",
	}
	projectSettled, err := client.SettleProjectEvidenceEmbedding(ctx, projectSettleRequest)
	require.NoError(t, err)
	require.Equal(t, "settled", projectSettled.GetSettlementStatus())
	require.Equal(t, freezeID, dispatchCtrl.lastProjectSettle.GetFreezeId())
	require.Equal(t, projectSettleRequest.GetIdentity().GetActorId(), dispatchCtrl.lastProjectSettle.GetIdentity().GetActorId())

	indexContext, err := client.GetProjectEvidenceIndexContext(ctx, &agentpb.ProjectEvidenceIndexContextRequest{
		Identity: projectPlanRequest.Identity,
	})
	require.NoError(t, err)
	require.True(t, indexContext.GetReady())
	require.Equal(t, "fixture-profile", indexContext.GetProfile())

	batchRequest := &agentpb.ReadProjectEvidenceIndexBatchRequest{
		Generation: indexContext.GetGeneration(), Owner: "fixture-worker", Epoch: 1,
	}
	_, err = client.ReadProjectEvidenceIndexBatch(t.Context(), batchRequest)
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	batch, err := client.ReadProjectEvidenceIndexBatch(ctx, batchRequest)
	require.NoError(t, err)
	require.Equal(t, batchRequest.GetGeneration(), batch.GetGeneration())

	lease := &agentpb.ProjectEvidenceIndexLease{Generation: batchRequest.GetGeneration(), Owner: batchRequest.GetOwner(), Epoch: batchRequest.GetEpoch()}
	page, err := client.PrepareProjectEvidenceShadowPage(ctx, lease)
	require.NoError(t, err)
	require.Len(t, page.GetVectors(), 1)
	require.Equal(t, []float32{0.25, 0.5}, page.GetVectors()[0].GetValues())
	ack := &agentpb.CommitProjectEvidenceShadowPageRequest{Lease: lease, VectorIds: []string{page.GetVectors()[0].GetVectorId()}}
	_, err = client.CommitProjectEvidenceShadowPage(t.Context(), ack)
	require.Equal(t, codes.Unauthenticated, status.Code(err))
	receipt, err := client.CommitProjectEvidenceShadowPage(ctx, ack)
	require.NoError(t, err)
	require.EqualValues(t, 1, receipt.GetAccepted())
}

func (*stubDispatchControl) PrepareProjectEvidenceShadowPage(_ context.Context, req *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceShadowPage, error) {
	return &agentpb.ProjectEvidenceShadowPage{Generation: req.GetGeneration(), Vectors: []*agentpb.ProjectEvidenceShadowVector{
		{VectorId: uuid.NewString(), Values: []float32{0.25, 0.5}},
	}}, nil
}
func (*stubDispatchControl) CommitProjectEvidenceShadowPage(_ context.Context, req *agentpb.CommitProjectEvidenceShadowPageRequest) (*agentpb.ProjectEvidenceShadowPageResult, error) {
	return &agentpb.ProjectEvidenceShadowPageResult{Accepted: int32(len(req.GetVectorIds()))}, nil
}

func (*stubDispatchControl) ValidateProjectEvidenceCandidates(context.Context, *agentpb.ValidateProjectEvidenceCandidatesRequest) (*agentpb.ValidateProjectEvidenceCandidatesResponse, error) {
	return &agentpb.ValidateProjectEvidenceCandidatesResponse{}, nil
}
