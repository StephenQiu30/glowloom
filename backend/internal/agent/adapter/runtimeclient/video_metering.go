package runtimeclient

import (
	"context"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// NewVideoTokenMeter connects the Go quote path to the Agent model runtime over HTTP.
func NewVideoTokenMeter(origin, token string) (func(context.Context, domain.VideoTokenTerms) (int64, error), error) {
	tr, err := newHTTPGatewayTransport(origin, token)
	if err != nil {
		return nil, err
	}
	return tr.estimateVideoTokens, nil
}
