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

	lis, err := net.Listen("tcp", "127.0.0.1:0")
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
}
