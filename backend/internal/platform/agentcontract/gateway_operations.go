package contract

import "context"

// GatewayReadRequest has no caller-supplied method, payload or relative URL.
// The gateway derives the exact read-only operation and credential headers.
type GatewayReadRequest struct {
	Kind       string            `json:"kind"`
	BaseURL    string            `json:"base_url"`
	APIKey     string            `json:"api_key"`
	Headers    map[string]string `json:"headers,omitempty"`
	ResourceID string            `json:"resource_id,omitempty"`
}

// GatewayReadResult preserves the original bytes for exact cost and identifier parsing.
type GatewayReadResult struct {
	Status    int    `json:"status"`
	Payload   []byte `json:"payload"`
	LatencyMS int64  `json:"latency_ms"`
}

// GatewayReader is the sole runtime transport for non-generating supplier operations.
type GatewayReader interface {
	ReadGateway(context.Context, GatewayReadRequest) (GatewayReadResult, error)
}
