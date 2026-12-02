package app

import (
	"context"
	"errors"
	"testing"

	"go.uber.org/zap"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"
)

func TestRelayReconnectsOnlyAfterTemporaryBrokerFailure(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	attempts := 0
	fatal := errors.New("invalid deployment")
	err := reconnectRelay(ctx, zap.NewNop(), func(context.Context) error {
		attempts++
		if attempts == 1 {
			return kafkaconn.ErrUnavailable
		}
		return fatal
	})
	if !errors.Is(err, fatal) || attempts != 2 {
		t.Fatalf("attempts %d, error %v", attempts, err)
	}
}
