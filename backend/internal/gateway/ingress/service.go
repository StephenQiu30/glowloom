// Package ingress exposes Glowloom's unified AI Gateway control-plane
// configuration APIs (/api/ai/admin/*) and public catalog/quote endpoints.
// Inference execution is owned exclusively by the billed execution boundary
// and the standalone AI Gateway runtime.
package ingress

import (
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// CallContext captures caller identity and telemetry metadata for one gateway invocation.
type CallContext struct {
	ScopeID        *uuid.UUID
	ActorID        *uuid.UUID
	ProjectID      *uuid.UUID
	RunID          *uuid.UUID
	Origin         string
	IdempotencyKey string
}

// Service owns AI Gateway control-plane operations: channel/model/route catalog
// persistence and upstream model discovery. Execution/scheduling lives in the
// execution boundary + AI Gateway runtime.
type Service struct {
	Store      *catalog.Store
	Discoverer *catalog.Discoverer
	AllowLocal bool
}

// NewService constructs a control-plane gateway Service.
func NewService(store *catalog.Store, allowPrivate bool, reader contract.GatewayReader) *Service {
	return &Service{
		Store:      store,
		Discoverer: catalog.NewGatewayDiscoverer(reader),
		AllowLocal: allowPrivate,
	}
}
