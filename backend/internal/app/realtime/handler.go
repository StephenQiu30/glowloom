// Package realtime connects business event owners to realtime projections and subscription topics.
package realtime

import (
	"context"
	"fmt"
	"maps"
	"slices"

	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

// Handler routes supported Kafka topics to their project-scoped projections.
type Handler struct {
	routes map[string]inbox.Handler
}

// NewHandler creates the project realtime subscriptions and their projections.
func NewHandler(processed realtime.ProcessedStore, sink realtime.Sink) *Handler {
	return &Handler{routes: map[string]inbox.Handler{
		operation.StatusChangedTopic: newOperationStatusHandler(processed, sink),
		realtime.ProjectChangedTopic: realtime.NewProjectChangedHandler(processed, sink),
		realtime.BudgetChangedTopic:  realtime.NewBudgetChangedHandler(processed, sink),
		realtime.BillingSettledTopic: realtime.NewBillingSettledHandler(processed, sink),
	}}
}

// Topics returns the subscribed topics in stable order.
func (h *Handler) Topics() []string {
	return slices.Sorted(maps.Keys(h.routes))
}

// Handle dispatches one record to its registered projection.
func (h *Handler) Handle(ctx context.Context, record inbox.Record) error {
	handler, ok := h.routes[record.Topic]
	if !ok {
		return fmt.Errorf("%w: unsupported topic %s", realtime.ErrInvalidEvent, record.Topic)
	}
	return handler.Handle(ctx, record)
}

var _ inbox.Handler = (*Handler)(nil)
