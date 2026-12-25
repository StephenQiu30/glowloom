package agentboundary_test

import (
	"context"
	"crypto/subtle"
	"net"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// Route the real Agent gateway to the in-process provider. Only the catalog
// and settlement peer are fixtures. Pi, the dispatch ledger, HTTP streaming,
// actor checks, grants and business receipts run through production code.
type piDispatchFixture struct {
	agentpb.UnimplementedAgentBusinessServer
	env                    nodeEnvironment
	origin, token, channel string
}

func (env nodeEnvironment) servePiDispatch(t *testing.T, origin, token string) string {
	t.Helper()
	var config net.ListenConfig
	listener, err := config.Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	server := grpc.NewServer(grpc.UnaryInterceptor(func(ctx context.Context, req any, _ *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
		auth := metadata.ValueFromIncomingContext(ctx, "authorization")
		aud := metadata.ValueFromIncomingContext(ctx, "x-agent-audience")
		if len(auth) != 1 || subtle.ConstantTimeCompare([]byte(auth[0]), []byte("Bearer "+token)) != 1 || len(aud) != 1 || aud[0] != "agent-business" {
			return nil, status.Error(codes.Unauthenticated, "fixture metadata")
		}
		return handler(ctx, req)
	}))
	agentpb.RegisterAgentBusinessServer(server, &piDispatchFixture{env: env, origin: origin, token: token, channel: uuid.NewString()})
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	t.Cleanup(func() { server.Stop(); require.NoError(t, <-done) })
	return listener.Addr().String()
}

func (f *piDispatchFixture) ListProjectSkills(context.Context, *agentpb.ListProjectSkillsRequest) (*agentpb.ListProjectSkillsResponse, error) {
	return &agentpb.ListProjectSkillsResponse{}, nil
}

func (f *piDispatchFixture) ResolveDispatchPlan(ctx context.Context, req *agentpb.ResolveDispatchPlanRequest) (*agentpb.ResolveDispatchPlanResponse, error) {
	id := req.GetIdentity()
	var sessionID string
	row := f.env.db.WithContext(ctx).Raw(`SELECT s.id FROM agent.service_runs r
		JOIN agent.service_sessions s ON s.id=r.session_id
		WHERE r.id=? AND s.actor_id=? AND s.org_id=? AND s.project_id=? AND s.scope_id=? AND s.archived_at IS NULL`,
		req.RunId, id.GetActorId(), id.GetOrgId(), id.GetProjectId(), id.GetScopeId()).Row()
	if err := row.Scan(&sessionID); err != nil || req.ModelKey == "" || req.InputHash == "" {
		return nil, status.Error(codes.PermissionDenied, "fixture scope")
	}
	output := int64(4096)
	if req.MaxOutputTokens > 0 {
		output = min(output, req.MaxOutputTokens)
	}
	return &agentpb.ResolveDispatchPlanResponse{
		ModelReleaseId: uuid.NewString(), FreezeId: req.DispatchId, DeadlineMs: 30000, MaxOutputTokens: output,
		Candidates: []*agentpb.GatewayCandidateChannel{{
			ChannelId: f.channel, ProviderId: "local", Protocol: "openai-compatible", BaseUrl: f.origin + "/api/ai",
			UpstreamModelId: req.ModelKey, ApiKey: f.token, CredentialVersion: "1", PurchaseRevision: "1",
			MaxConcurrency: 8, RpmLimit: 1000, QuotaGroupId: f.channel, AllowPrivateNetwork: true, SupportsStreaming: true,
			ExtraHeaders: map[string]string{
				"X-Agent-Audience": "agent-business", "X-Glowloom-Actor-Id": id.GetActorId(), "X-Glowloom-Org-Id": id.GetOrgId(),
				"X-Glowloom-Scope-Id": id.GetScopeId(), "X-Glowloom-Project-Id": id.GetProjectId(),
				"X-Glowloom-Run-Id": req.RunId, "X-Glowloom-Session-Id": sessionID,
			},
		}},
	}, nil
}
func (f *piDispatchFixture) SettleDispatch(_ context.Context, req *agentpb.SettleDispatchRequest) (*agentpb.SettleDispatchResponse, error) {
	if req.ChannelId != f.channel || req.DispatchId == "" || req.AttemptId == "" || req.FreezeId == "" {
		return nil, status.Error(codes.InvalidArgument, "fixture settlement")
	}
	return &agentpb.SettleDispatchResponse{SettlementStatus: "settled", ReceiptId: uuid.NewString()}, nil
}
