// Package application provides realtime event projections and the event sink contract.
package application

import (
	"context"
	"encoding/json"
	"errors"
)

// ErrInvalidEvent means the record cannot be safely projected.
var ErrInvalidEvent = errors.New("invalid realtime event")

// Event is a project-scoped SSE event. ID stays equal to the Kafka event ID.
type Event struct {
	ID              string
	ProjectID       string
	Type            string
	OperationID     string
	BatchID         string
	TargetType      string
	TargetID        string
	Status          string
	Progress        json.RawMessage
	Revision        int64
	Change          string
	AvailableMicros int64
}

// ProcessedStore commits a consumer marker after its external effect succeeds.
type ProcessedStore interface {
	ProcessExternalOnce(context.Context, string, string, func(context.Context) error) (bool, error)
}

// Sink stores and publishes one realtime event.
type Sink interface {
	Publish(context.Context, Event) error
}
