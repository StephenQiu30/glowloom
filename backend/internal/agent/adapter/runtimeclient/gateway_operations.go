package runtimeclient

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// ReadGateway performs a read-only supplier operation via the configured gateway.
// No provider error text, headers or URLs are passed through to admin callers.
func (c *GatewayClient) ReadGateway(ctx context.Context, in contract.GatewayReadRequest) (contract.GatewayReadResult, error) {
	unavailable := errors.New("gateway read unavailable")
	var out contract.GatewayReadResult
	if c == nil || c.httpTransport == nil || in.Kind == "" || in.BaseURL == "" || in.APIKey == "" {
		return out, unavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	response, err := c.httpTransport.doJSON(ctx, http.MethodPost, "/internal/gateway/v2/operations", in)
	if err != nil {
		return out, unavailable
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return out, unavailable
	}
	limit := 4 << 20
	switch in.Kind {
	case "router_models":
		limit = 16 << 20
	case "router_cost":
		limit = 64 << 10
	}
	// base64 and small JSON envelope, with no trailing/truncated document.
	maxWire := int64(limit*4/3 + 4096)
	payload, err := io.ReadAll(io.LimitReader(response.Body, maxWire+1))
	if err != nil || int64(len(payload)) > maxWire || json.Unmarshal(payload, &out) != nil || len(out.Payload) > limit ||
		out.Status < 100 || out.Status >= 600 || (out.Status == http.StatusSwitchingProtocols) != (in.Kind == "speech_access" && out.Status < 400) {
		return contract.GatewayReadResult{}, unavailable
	}
	if out.Status >= 300 {
		out.Payload = nil
	}
	return out, nil
}
