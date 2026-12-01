// Package realtime connects business event owners to realtime projections and subscription topics.
package realtime

import (
	"context"
	"fmt"
	"maps"
	"slices"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

const maxProjectEventPayloadSize = 32 * 1024

type projection struct {
	decode func(inbox.Record) (realtime.Event, error)
	label  string
}

type processedStore interface {
	ProcessExternalOnce(context.Context, string, string, func(context.Context) error) (bool, error)
}

type eventSink interface {
	Publish(context.Context, realtime.Event) error
}

// Handler routes supported Kafka topics to their project-scoped projections.
type Handler struct {
	routes    map[string]projection
	processed processedStore
	sink      eventSink
}

// NewHandler creates the project realtime subscriptions and their projections.
func NewHandler(processed processedStore, sink eventSink) *Handler {
	return &Handler{
		routes: map[string]projection{
			operationdomain.StatusChangedTopic:  {decode: projectOperationStatus, label: "realtime"},
			workspacesource.ProjectChangedTopic: {decode: projectChanged, label: "project realtime"},
			WalletChangedTopic:                  {decode: walletChanged, label: "wallet realtime"},
			billing.BudgetChangedTopic:          {decode: projectBudgetChanged, label: "budget realtime"},
			billing.SettledTopic:                {decode: projectBillingSettled, label: "settlement realtime"},
		},
		processed: processed,
		sink:      sink,
	}
}

// Topics returns the subscribed topics in stable order.
func (h *Handler) Topics() []string {
	return slices.Sorted(maps.Keys(h.routes))
}

// Handle dispatches one record to its registered projection.
func (h *Handler) Handle(ctx context.Context, record inbox.Record) error {
	route, ok := h.routes[record.Topic]
	if !ok {
		return fmt.Errorf("%w: unsupported topic %s", realtime.ErrInvalidEvent, record.Topic)
	}
	event, err := route.decode(record)
	if err != nil {
		return err
	}
	// Commit the marker only after the external effect succeeds.
	_, err = h.processed.ProcessExternalOnce(ctx, "realtime", event.ID, func(ctx context.Context) error {
		return h.sink.Publish(ctx, event)
	})
	if err != nil {
		return fmt.Errorf("publish %s event %s: %w", route.label, event.ID, err)
	}
	return nil
}

var _ inbox.Handler = (*Handler)(nil)
