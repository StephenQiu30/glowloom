// Package kafkaconn owns the Kafka client used by backend event adapters.
package kafkaconn

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"

	"github.com/twmb/franz-go/pkg/kerr"
	"github.com/twmb/franz-go/pkg/kgo"
)

var (
	// ErrUnavailable identifies a transient broker outage at the Kafka boundary.
	ErrUnavailable = errors.New("broker unavailable")
	// ErrBrokersRequired means no Kafka seed broker is configured.
	ErrBrokersRequired = errors.New("GLOWLOOM_KAFKA_BROKERS is required")
	// ErrInvalidBrokers means the broker list is not comma-separated host:port addresses.
	ErrInvalidBrokers = errors.New("invalid GLOWLOOM_KAFKA_BROKERS")
)

// Connection owns a Kafka client. Close releases its background resources.
type Connection struct {
	Client *kgo.Client
}

// Open creates a client from comma-separated broker addresses. Ping confirms reachability.
func Open(brokers string, options ...kgo.Opt) (*Connection, error) {
	if strings.TrimSpace(brokers) == "" {
		return nil, ErrBrokersRequired
	}
	seeds := strings.Split(brokers, ",")
	for i, seed := range seeds {
		seed = strings.TrimSpace(seed)
		host, port, err := net.SplitHostPort(seed)
		if err != nil || host == "" || strings.Contains(host, "/") {
			return nil, ErrInvalidBrokers
		}
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return nil, ErrInvalidBrokers
		}
		seeds[i] = seed
	}
	opts := []kgo.Opt{kgo.SeedBrokers(seeds...), kgo.ClientID("glowloom-backend")}
	client, err := kgo.NewClient(append(opts, options...)...)
	if err != nil {
		return nil, fmt.Errorf("create Kafka client: %w", err)
	}
	return &Connection{Client: client}, nil
}

// Ping sends a broker metadata request without creating topics or writing records.
func (c *Connection) Ping(ctx context.Context) error {
	if err := c.Client.Ping(ctx); err != nil {
		return fmt.Errorf("ping Kafka: %w", BrokerError(err))
	}
	return nil
}

// Close stops the Kafka client and releases its resources.
func (c *Connection) Close() {
	c.Client.Close()
}

// BrokerError preserves permanent authorization and configuration failures.
func BrokerError(err error) error {
	var transport net.Error
	switch {
	case errors.Is(err, kerr.IllegalGeneration), errors.Is(err, kerr.UnknownMemberID), errors.Is(err, kerr.RebalanceInProgress),
		errors.Is(err, kerr.FencedMemberEpoch), errors.Is(err, kerr.StaleMemberEpoch):
		return errors.Join(ErrUnavailable, err)
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &transport) || kerr.IsRetriable(err) {
		return errors.Join(ErrUnavailable, err)
	}
	return err
}
