package runtimeclient

import (
	"context"
	"fmt"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// NewVideoTokenMeter connects the Go quote path to the Agent model runtime.
// Supports both native Fastify HTTP ("http(s)://") and legacy gRPC ("grpc://").
func NewVideoTokenMeter(origin, token string) (func(context.Context, domain.VideoTokenTerms) (int64, error), error) {
	if strings.HasPrefix(origin, "http://") || strings.HasPrefix(origin, "https://") {
		tr, err := newHTTPGatewayTransport(origin, token)
		if err != nil {
			return nil, err
		}
		return tr.estimateVideoTokens, nil
	}
	transport, err := newGRPCTransport(origin, token)
	if err != nil {
		return nil, err
	}
	return transport.estimateVideoTokens, nil
}

func (g *grpcTransport) estimateVideoTokens(ctx context.Context, terms domain.VideoTokenTerms) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	conn, err := g.dial()
	if err != nil {
		return 0, fmt.Errorf("%w: connect Agent video meter: %w", domain.ErrUnavailable, err)
	}
	defer func() { _ = conn.Close() }()

	result, err := agentpb.NewAiRuntimeGatewayClient(conn).EstimateVideoTokens(g.outgoingContext(ctx), &agentpb.EstimateVideoTokensRequest{
		DurationSeconds: terms.Seconds,
		Width:           terms.Geometry.Width,
		Height:          terms.Geometry.Height,
		FramesPerSecond: terms.FramesPerSecond,
		PixelsPerToken:  terms.PixelsPerToken,
		MinimumTokens:   terms.MinimumTokens,
		MaximumTokens:   terms.MaximumTokens,
	})
	switch status.Code(err) {
	case codes.OK:
		return result.GetTokens(), nil
	case codes.InvalidArgument:
		return 0, domain.ErrInvalid
	default:
		return 0, fmt.Errorf("%w: estimate video tokens: %w", domain.ErrUnavailable, err)
	}
}
