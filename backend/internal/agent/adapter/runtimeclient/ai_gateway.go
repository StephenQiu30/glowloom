package runtimeclient

import (
	"context"

	"golang.org/x/sync/semaphore"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// GatewayClient calls the standalone Agent AI Runtime Gateway over Fastify HTTP+SSE.
type GatewayClient struct {
	httpTransport *httpGatewayTransport
	inspections   *semaphore.Weighted
}

// NewGatewayClient constructs an authenticated HTTP+SSE AI Runtime Gateway client.
func NewGatewayClient(origin, token string) (*GatewayClient, error) {
	httpTr, err := newHTTPGatewayTransport(origin, token)
	if err != nil {
		return nil, err
	}
	return &GatewayClient{httpTransport: httpTr, inspections: semaphore.NewWeighted(8)}, nil
}

// Close is a no-op for the pooled HTTP transport.
func (c *GatewayClient) Close() error {
	return nil
}

// AcknowledgeSettlement confirms a committed debit. It cannot generate or charge.
func (c *GatewayClient) AcknowledgeSettlement(ctx context.Context, req *contract.AcknowledgeSettlementRequest) error {
	if c == nil || c.httpTransport == nil {
		return domain.ErrUnavailable
	}
	return c.httpTransport.acknowledgeSettlement(ctx, req)
}

// GenerateText invokes Agent's synchronous text generation endpoint over HTTP.
func (c *GatewayClient) GenerateText(ctx context.Context, req *contract.GatewayTextRequest) (*contract.GatewayTextResponse, error) {
	if c == nil || c.httpTransport == nil {
		return nil, domain.ErrUnavailable
	}
	return c.httpTransport.generateText(ctx, req)
}

// StreamText invokes Agent's SSE streaming text endpoint and delivers every frame to onFrame.
func (c *GatewayClient) StreamText(ctx context.Context, req *contract.GatewayTextRequest, onFrame func(*contract.GatewayStreamFrame) error) error {
	if c == nil || c.httpTransport == nil {
		return domain.ErrUnavailable
	}
	return c.httpTransport.streamText(ctx, req, onFrame)
}

// GenerateEmbedding invokes Agent's embedding endpoint over HTTP.
func (c *GatewayClient) GenerateEmbedding(ctx context.Context, req *contract.GatewayEmbeddingRequest) (*contract.GatewayEmbeddingResponse, error) {
	if c == nil || c.httpTransport == nil {
		return nil, domain.ErrUnavailable
	}
	return c.httpTransport.generateEmbedding(ctx, req)
}

func isProvenPreSendErrorCode(code string) bool {
	return code == "no_healthy_channel" || code == "provider_pre_send_failed"
}

// GetMediaTask reads only an existing Agent binding. An empty result is
// inconclusive: it never permits a second submission or a refund.
func (c *GatewayClient) GetMediaTask(ctx context.Context, binding *contract.GatewayMediaDispatch) (string, error) {
	if c == nil || c.httpTransport == nil {
		return "", domain.ErrUnavailable
	}
	return c.httpTransport.getMediaTask(ctx, binding)
}

// GetImageFailure reads a bounded diagnostic only. It cannot return a task
// identifier, grant a send, or establish the financial outcome.
func (c *GatewayClient) GetImageFailure(ctx context.Context, binding *contract.GatewayMediaDispatch) (string, error) {
	if c == nil || c.httpTransport == nil || binding == nil {
		return "", domain.ErrUnavailable
	}
	return c.httpTransport.getImageFailure(ctx, binding)
}

// GenerateMedia reassembles one native receipt over HTTP.
func (c *GatewayClient) GenerateMedia(ctx context.Context, req *contract.GatewayMediaRequest) (*contract.GatewayMediaChunk, error) {
	if c == nil || c.httpTransport == nil {
		return nil, domain.ErrUnavailable
	}
	return c.httpTransport.generateMedia(ctx, req)
}

// SelectChannel asks the Agent scheduler to choose among already authorized, secret-free routes.
func (c *GatewayClient) SelectChannel(ctx context.Context, in *contract.GatewaySelectionRequest) (*contract.GatewaySelectionResponse, error) {
	if c == nil || c.httpTransport == nil {
		return nil, domain.ErrUnavailable
	}
	return c.httpTransport.selectChannel(ctx, in)
}
