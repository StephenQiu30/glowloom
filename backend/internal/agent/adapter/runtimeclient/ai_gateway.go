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

// GatewayClient calls the standalone Agent AI Runtime Gateway over Fastify HTTP+SSE (preferred) or gRPC.
type GatewayClient struct {
	httpTransport *httpGatewayTransport
	transport     *grpcTransport
	mu            sync.Mutex
	conn          *grpc.ClientConn
	external      bool
}

// NewGatewayClient constructs an authenticated AI Runtime Gateway client.
// Origins with "http://" or "https://" use Fastify HTTP+SSE; "grpc://" uses legacy gRPC.
func NewGatewayClient(origin, token string) (*GatewayClient, error) {
	if strings.HasPrefix(origin, "http://") || strings.HasPrefix(origin, "https://") {
		httpTr, err := newHTTPGatewayTransport(origin, token)
		if err != nil {
			return nil, err
		}
		return &GatewayClient{httpTransport: httpTr}, nil
	}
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

// AcknowledgeSettlement confirms a committed debit. It cannot generate or charge.
func (c *GatewayClient) AcknowledgeSettlement(ctx context.Context, req *agentpb.AcknowledgeSettlementRequest) error {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.acknowledgeSettlement(ctx, req)
	}
	rpcClient, err := c.client()
	if err != nil {
		return err
	}
	resp, err := rpcClient.AcknowledgeSettlement(c.transport.outgoingContext(ctx), req)
	if err != nil {
		return err
	}
	if !resp.GetAcknowledged() {
		return domain.ErrConflict
	}
	return nil
}

// GenerateText invokes AiRuntimeGateway.GenerateText over gRPC.
func (c *GatewayClient) GenerateText(ctx context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.generateText(ctx, req)
	}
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
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.streamText(ctx, req, onFrame)
	}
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
			if !receivedAny && isProvenPreSendErrorCode(frame.GetErrorCode()) &&
				frame.GetProviderRequestId() == "" && frame.GetUsage() == nil && len(frame.GetRawUsageJson()) == 0 && frame.GetToolCall() == nil &&
				frame.GetTextDelta() == "" && frame.GetReasoningDelta() == "" && frame.GetFinishReason() == "" {
				return fmt.Errorf("%w: %s", application.ErrNotSent, frame.GetErrorMessage())
			}
			return fmt.Errorf("%w: %s (%s)", domain.ErrUnknown, frame.GetErrorCode(), frame.GetErrorMessage())
		}
		receivedAny = true
		if onFrame != nil {
			if cbErr := onFrame(frame); cbErr != nil {
				return cbErr
			}
		}
	}
}

// GenerateEmbedding invokes AiRuntimeGateway.GenerateEmbedding over gRPC.
func (c *GatewayClient) GenerateEmbedding(ctx context.Context, req *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error) {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.generateEmbedding(ctx, req)
	}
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
	return code == "no_healthy_channel" || code == "provider_pre_send_failed"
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
		if !receivedAnyFrame && isProvenPreSendErrorCode(st.Message()) {
			return fmt.Errorf("%w: %s", application.ErrNotSent, st.Message())
		}
		return domain.ErrUnknown
	default:
		return domain.ErrUnknown
	}
}

// GetMediaTask reads only an existing Agent binding. An empty result is
// inconclusive: it never permits a second submission or a refund.
func (c *GatewayClient) GetMediaTask(ctx context.Context, binding *agentpb.GatewayMediaDispatch) (string, error) {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.getMediaTask(ctx, binding)
	}
	client, err := c.client()
	if err != nil {
		return "", err
	}
	response, err := client.GetMediaTask(c.transport.outgoingContext(ctx), binding)
	if err != nil {
		return "", err
	}
	return response.GetTaskId(), nil
}

// GenerateMedia reassembles one native receipt. A failed stream may already have
// incurred a charge, including failures before the first response chunk.
func (c *GatewayClient) GenerateMedia(ctx context.Context, req *agentpb.GatewayMediaRequest) (*agentpb.GatewayMediaChunk, error) {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.generateMedia(ctx, req)
	}
	client, err := c.client()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if req == nil || len(req.Payload) > 64<<20 {
		return nil, application.ErrNotSent
	}
	if len(req.Payload) <= 512<<10 {
		stream, err := client.GenerateMedia(c.transport.outgoingContext(ctx), req)
		if err != nil {
			return nil, domain.ErrUnknown
		}
		return readMediaReceipt(stream)
	}
	stream, err := client.UploadMedia(c.transport.outgoingContext(ctx))
	if err != nil {
		return nil, domain.ErrUnknown
	}
	// Only a completed upload can start a generation. Continuations carry no metadata.
	payload := req.Payload
	first := &agentpb.GatewayMediaRequest{Adapter: req.Adapter, BaseUrl: req.BaseUrl, ApiKey: req.ApiKey, TimeoutMs: req.TimeoutMs, Operation: req.Operation, ModelId: req.ModelId, TaskId: req.TaskId, RequestId: req.RequestId, Channel: req.Channel, NativePath: req.NativePath, Dispatch: req.Dispatch}
	for {
		n := min(len(payload), 512<<10)
		first.Payload = payload[:n]
		if err := stream.Send(first); err != nil {
			return nil, domain.ErrUnknown
		}
		payload = payload[n:]
		if len(payload) == 0 {
			break
		}
		first = &agentpb.GatewayMediaRequest{}
	}
	if err := stream.CloseSend(); err != nil {
		return nil, domain.ErrUnknown
	}
	return readMediaReceipt(stream)
}

func readMediaReceipt(stream interface {
	Recv() (*agentpb.GatewayMediaChunk, error)
}) (*agentpb.GatewayMediaChunk, error) {
	var result *agentpb.GatewayMediaChunk
	for {
		chunk, err := stream.Recv()
		if errors.Is(err, io.EOF) && result != nil {
			return result, nil
		}
		if err != nil && result == nil {
			// Only an explicit, authenticated refusal before dispatch proves no
			// purchase was issued. Transport loss after any chunk is uncertain.
			if st, ok := status.FromError(err); ok && st.Code() == codes.Unavailable && st.Message() == "provider_pre_send_failed" {
				return nil, application.ErrNotSent
			}
		}
		if err != nil || chunk == nil || len(chunk.Data) == 0 || len(chunk.Data) > 64<<20 {
			return nil, domain.ErrUnknown
		}
		if result == nil {
			result = chunk
			continue
		}
		if len(result.Data)+len(chunk.Data) > 64<<20 || chunk.GetDispatchId() != result.GetDispatchId() ||
			chunk.GetAttemptId() != result.GetAttemptId() || chunk.HttpStatus != result.HttpStatus || chunk.ContentType != result.ContentType ||
			chunk.RequestId != "" && chunk.RequestId != result.RequestId {
			return nil, domain.ErrUnknown
		}
		result.Data = append(result.Data, chunk.Data...)
	}
}

// SelectChannel asks the Agent scheduler to choose among already authorized, secret-free routes.
func (c *GatewayClient) SelectChannel(ctx context.Context, in *agentpb.GatewaySelectionRequest) (*agentpb.GatewaySelectionResponse, error) {
	if c != nil && c.httpTransport != nil {
		return c.httpTransport.selectChannel(ctx, in)
	}
	client, err := c.client()
	if err != nil {
		return nil, err
	}
	return client.SelectChannel(c.transport.outgoingContext(ctx), in)
}
