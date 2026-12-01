// Package application provides contracts for realtime events and their delivery.
package application

import (
	"encoding/json"
	"errors"
)

// ErrInvalidEvent means the record cannot be safely projected.
var ErrInvalidEvent = errors.New("invalid realtime event")

// Event is a project-scoped SSE event. ID stays equal to the Kafka event ID.
type Event struct {
	ID              string
	ScopeID         string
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

// WalletChannel scopes wallet notifications independently of project streams.
func WalletChannel(scope string) string { return "wallet:" + scope }
