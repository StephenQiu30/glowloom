package runtimeclient_test

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

type videoMeterStub struct {
	agentpb.UnimplementedAiRuntimeGatewayServer
	token string
}

func (s videoMeterStub) EstimateVideoTokens(ctx context.Context, req *agentpb.EstimateVideoTokensRequest) (*agentpb.EstimateVideoTokensResponse, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	auth := md.Get("authorization")
	audience := md.Get("x-agent-audience")
	if len(auth) != 1 || auth[0] != "Bearer "+s.token || len(audience) != 1 || audience[0] != "agent" {
		return nil, status.Error(codes.Unauthenticated, "invalid service identity")
	}
	if req.GetDurationSeconds() != 5 || req.GetWidth() != 1280 || req.GetHeight() != 720 ||
		req.GetFramesPerSecond() != 24 || req.GetPixelsPerToken() != 1024 ||
		req.GetMinimumTokens() != 0 || req.GetMaximumTokens() < 108000 {
		return nil, status.Error(codes.InvalidArgument, "invalid metering terms")
	}
	return &agentpb.EstimateVideoTokensResponse{Tokens: 108000}, nil
}

func TestVideoTokenMeterPropagatesQuoteTerms(t *testing.T) {
	token := strings.Repeat("t", 32)
	var listen net.ListenConfig
	listener, err := listen.Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	agentpb.RegisterAiRuntimeGatewayServer(server, videoMeterStub{token: token})
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)

	meter, err := runtimeclient.NewVideoTokenMeter("grpc://"+listener.Addr().String(), token)
	if err != nil {
		t.Fatal(err)
	}
	terms := domain.VideoTokenTerms{
		Geometry: domain.VideoGeometry{Width: 1280, Height: 720},
		Seconds:  5, FramesPerSecond: 24, PixelsPerToken: 1024, MaximumTokens: 324000,
	}
	if got, err := meter(t.Context(), terms); err != nil || got != 108000 {
		t.Fatalf("meter = %d, %v, want 108000", got, err)
	}
	terms.MaximumTokens = 107999
	if _, err := meter(t.Context(), terms); !errors.Is(err, domain.ErrInvalid) {
		t.Fatalf("out-of-bounds estimate error = %v", err)
	}
}
