package runtimeclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// GatewayClient calls the standalone Agent AiRuntimeGateway gRPC service
// for synchronous text generation, streaming text generation, and embeddings.
type GatewayClient struct {
	transport *grpcTransport
	mu        sync.Mutex
	conn      *grpc.ClientConn
	external  bool
}

// NewGatewayClient constructs an authenticated AiRuntimeGateway gRPC client.
func NewGatewayClient(origin, token string) (*GatewayClient, error) {
	transport, err := newGRPCTransport(origin, token)
	if err != nil {
		return nil, err
	}
	return &GatewayClient{transport: transport}, nil
}

// NewGatewayClientWithConn wraps an existing gRPC ClientConn (primarily for tests).
func NewGatewayClientWithConn(conn *grpc.ClientConn, token string) (*GatewayClient, error) {
	if conn == nil || len(token) < 32 {
		return nil, fmt.Errorf("invalid Agent gRPC gateway client configuration")
	}
	return &GatewayClient{
		transport: &grpcTransport{token: token},
		conn:      conn,
		external:  true,
	}, nil
}

// Close closes the owned gRPC channel, if any.
func (c *GatewayClient) Close() error {
	if c == nil || c.external {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		return nil
	}
	err := c.conn.Close()
	c.conn = nil
	return err
}

func (c *GatewayClient) client() (agentpb.AiRuntimeGatewayClient, error) {
	if c == nil || c.transport == nil {
		return nil, domain.ErrUnavailable
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		conn, err := c.transport.dial()
		if err != nil {
			return nil, fmt.Errorf("%w: dial agent gateway: %w", application.ErrNotSent, err)
		}
		c.conn = conn
	}
	return agentpb.NewAiRuntimeGatewayClient(c.conn), nil
}

// GenerateText invokes AiRuntimeGateway.GenerateText over gRPC.
func (c *GatewayClient) GenerateText(ctx context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
	rpcClient, err := c.client()
	if err != nil {
		return nil, err
	}
	resp, err := rpcClient.GenerateText(c.transport.outgoingContext(ctx), req)
	if err != nil {
		return nil, classifyGatewayRPCError(err, false)
	}
	return resp, nil
}

// StreamText invokes AiRuntimeGateway.StreamText and delivers every frame to onFrame.
func (c *GatewayClient) StreamText(ctx context.Context, req *agentpb.GatewayTextRequest, onFrame func(*agentpb.GatewayStreamFrame) error) error {
	rpcClient, err := c.client()
	if err != nil {
		return err
	}
	stream, err := rpcClient.StreamText(c.transport.outgoingContext(ctx), req)
	if err != nil {
		return classifyGatewayRPCError(err, false)
	}
	receivedAny := false
	for {
		frame, recvErr := stream.Recv()
		if errors.Is(recvErr, io.EOF) {
			return nil
		}
		if recvErr != nil {
			return classifyGatewayRPCError(recvErr, receivedAny)
		}
		if frame.GetFrameType() == "error" {
			if !receivedAny && isProvenPreSendErrorCode(frame.GetErrorCode()) {
				return fmt.Errorf("%w: %s", application.ErrNotSent, frame.GetErrorMessage())
			}
			return fmt.Errorf("%w: %s (%s)", domain.ErrUnknown, frame.GetErrorCode(), frame.GetErrorMessage())
		}
		if frame.GetFrameType() == "text_delta" || frame.GetFrameType() == "reasoning_delta" || frame.GetFrameType() == "tool_call" {
			receivedAny = true
		}
		if onFrame != nil {
			if cbErr := onFrame(frame); cbErr != nil {
				return cbErr
			}
		}
	}
}

// GenerateEmbedding invokes AiRuntimeGateway.GenerateEmbedding over gRPC.
func (c *GatewayClient) GenerateEmbedding(ctx context.Context, req *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error) {
	rpcClient, err := c.client()
	if err != nil {
		return nil, err
	}
	resp, err := rpcClient.GenerateEmbedding(c.transport.outgoingContext(ctx), req)
	if err != nil {
		return nil, classifyGatewayRPCError(err, false)
	}
	return resp, nil
}

func isProvenPreSendErrorCode(code string) bool {
	switch strings.TrimSpace(code) {
	case "no_healthy_channel", "provider_pre_send_failed", "provider_connect_failed", "provider_auth_failed", "shutting_down":
		return true
	default:
		return false
	}
}

func classifyGatewayRPCError(err error, receivedAnyFrame bool) error {
	if err == nil {
		return nil
	}
	st, ok := status.FromError(err)
	if !ok {
		return domain.ErrUnknown
	}
	switch st.Code() {
	case codes.InvalidArgument:
		if !receivedAnyFrame {
			return fmt.Errorf("%w: %s", domain.ErrInvalid, st.Message())
		}
		return domain.ErrUnknown
	case codes.Unavailable:
		msg := strings.ToLower(st.Message())
		if !receivedAnyFrame && (strings.Contains(msg, "no_healthy_channel") ||
			strings.Contains(msg, "provider_pre_send_failed") ||
			strings.Contains(msg, "shutting_down") ||
			strings.Contains(msg, "connection refused") ||
			strings.Contains(msg, "connect:")) {
			return fmt.Errorf("%w: %s", application.ErrNotSent, st.Message())
		}
		return domain.ErrUnknown
	default:
		return domain.ErrUnknown
	}
}

// GenerateMedia reassembles one native receipt. A failed stream may already have
// incurred a charge, including failures before the first response chunk.
func (c *GatewayClient) GenerateMedia(ctx context.Context, req *agentpb.GatewayMediaRequest) (*agentpb.GatewayMediaChunk, error) {
	client, err := c.client()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stream, err := client.GenerateMedia(c.transport.outgoingContext(ctx), req)
	if err != nil {
		return nil, domain.ErrUnknown
	}
	var result *agentpb.GatewayMediaChunk
	for {
		chunk, err := stream.Recv()
		if errors.Is(err, io.EOF) && result != nil {
			return result, nil
		}
		if err != nil || chunk == nil || len(chunk.Data) == 0 {
			return nil, domain.ErrUnknown
		}
		if result == nil {
			result = chunk
			continue
		}
		if len(result.Data)+len(chunk.Data) > 64<<20 {
			return nil, domain.ErrUnknown
		}
		result.Data = append(result.Data, chunk.Data...)
	}
}
