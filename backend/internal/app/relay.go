package app

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/kafkaconn"

	"go.uber.org/zap"

	kafkainbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/kafka"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	outboxapp "github.com/StephenQiu30/glowloom-server/backend/internal/platform/outbox"
)

const (
	realtimeConsumerGroup = "glowloom-realtime"
	auditConsumerGroup    = "glowloom-audit"
)

type relayRuntime struct {
	outbox   *outboxapp.Relay
	realtime *kafkainbox.Consumer
	audit    *kafkainbox.Consumer
	canvas   *kafkainbox.Consumer
}

// RunRelay publishes Outbox rows, consumes projections, and starts confirmed workflows.
func RunRelay(ctx context.Context, cfg config.Config, logger *zap.Logger) error {
	return RunWithHealth(ctx, "relay", cfg.RelayHealthAddr, logger, func(ctx context.Context) error {
		return reconnectRelay(ctx, logger, func(ctx context.Context) error {
			runtime, cleanup, err := initializeRelay(ctx, cfg, logger)
			if err != nil {
				return fmt.Errorf("initialize relay: %w", err)
			}
			defer cleanup()
			logger.Info("relay running", zap.Strings("consumer_groups", []string{realtimeConsumerGroup, auditConsumerGroup}))
			loops := []relayLoop{{"outbox", runtime.outbox.Run}, {"realtime", runtime.realtime.Run}, {"audit", runtime.audit.Run}}
			if runtime.canvas != nil {
				loops = append(loops, relayLoop{"canvas", func(ctx context.Context) error {
					for ctx.Err() == nil {
						if err := runtime.canvas.Run(ctx); err != nil && ctx.Err() == nil {
							logger.Warn("Canvas lifecycle delivery pending", zap.Error(err))
							select {
							case <-ctx.Done():
							case <-time.After(time.Second):
							}
						}
					}
					return nil
				}})
			}
			return runRelayLoops(ctx, loops)
		})
	})
}

func reconnectRelay(ctx context.Context, logger *zap.Logger, run func(context.Context) error) error {
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := run(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if !errors.Is(err, kafkaconn.ErrUnavailable) {
			return err
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		logger.Warn("Kafka relay reconnecting", zap.Duration("retry_in", delay), zap.Error(err))
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(delay):
		}
		delay = min(30*time.Second, delay*2)
	}
	return nil
}

type relayLoop struct {
	name string
	run  func(context.Context) error
}

func runRelayLoops(ctx context.Context, loops []relayLoop) error {
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	results := make(chan relayResult, len(loops))
	for _, loop := range loops {
		go func() { results <- relayResult{loop.name, loop.run(runCtx)} }()
	}
	first := <-results
	parentCancelled := ctx.Err() != nil
	cancel()
	var failure error
	for i := 0; i < len(loops); i++ {
		item := first
		if i > 0 {
			item = <-results
		}
		if item.err != nil && !errors.Is(item.err, context.Canceled) && failure == nil {
			failure = fmt.Errorf("%s relay loop: %w", item.name, item.err)
		}
	}
	if failure != nil {
		return failure
	}
	if parentCancelled {
		return nil
	}
	if first.err != nil {
		return fmt.Errorf("%s relay loop: %w", first.name, first.err)
	}
	return fmt.Errorf("%s relay loop stopped unexpectedly", first.name)
}

type relayResult struct {
	name string
	err  error
}
