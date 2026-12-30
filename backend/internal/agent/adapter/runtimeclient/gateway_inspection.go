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

func (c *GatewayClient) inspect(ctx context.Context, action string, input, output any) error {
	unavailable := errors.New("gateway inspection unavailable")
	if c == nil || c.httpTransport == nil {
		return unavailable
	}
	ctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	res, err := c.httpTransport.doJSON(ctx, http.MethodPost, "/internal/gateway/v2/"+action, input)
	if err != nil {
		return unavailable
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return unavailable
	}
	const limit = 1 << 20
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(b) > limit || json.Unmarshal(b, output) != nil {
		return unavailable
	}
	return nil
}

// InspectGateway fetches technical evidence; business history never depends on it.
func (c *GatewayClient) InspectGateway(ctx context.Context, requestID string) (contract.GatewayInspection, error) {
	if c == nil || c.inspections == nil || !c.inspections.TryAcquire(1) {
		return contract.GatewayInspection{}, errors.New("gateway diagnostic capacity unavailable")
	}
	defer c.inspections.Release(1)
	var result contract.GatewayInspection
	query := map[string]string{}
	if requestID != "" {
		query["request_id"] = requestID
	}
	if err := c.inspect(ctx, "diagnostics", query, &result); err != nil {
		return contract.GatewayInspection{}, err
	}
	if result.Instance == "" || result.ObservedAt.IsZero() {
		return contract.GatewayInspection{}, errors.New("invalid gateway inspection")
	}
	return result, nil
}

// PreviewGateway reads shared headroom without acquiring a lease or resolving credentials.
func (c *GatewayClient) PreviewGateway(ctx context.Context, in contract.GatewayPreviewInput) (contract.GatewayDecision, error) {
	var result contract.GatewayDecision
	for _, m := range in.Candidates {
		if m == nil || m.APIKey != "" || len(m.ExtraHeaders) > 0 || m.AuthorizedAttemptID != nil || m.AllowPrivateNetwork {
			return result, errors.New("invalid gateway preview")
		}
	}
	if err := c.inspect(ctx, "preview", in, &result); err != nil {
		return contract.GatewayDecision{}, err
	}
	if result.Instance == "" || result.ObservedAt.IsZero() || len(result.Entries) != len(in.Candidates) {
		return contract.GatewayDecision{}, errors.New("invalid gateway preview")
	}
	return result, nil
}

// SetExecutionLimit requires an acknowledgement of the exact requested limit.
func (c *GatewayClient) SetExecutionLimit(ctx context.Context, cmd contract.GatewayExecutionLimit) error {
	var ack contract.GatewayExecutionLimit
	if err := c.inspect(ctx, "execution-limit", cmd, &ack); err != nil {
		return err
	}
	if ack.RPM != cmd.RPM {
		return errors.New("invalid gateway limit acknowledgement")
	}
	return nil
}
