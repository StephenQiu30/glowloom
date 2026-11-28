package application

import (
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// QuoteModelIdentity identifies a model before its quote contract is loaded.
type QuoteModelIdentity struct {
	Key        string
	Capability string
}

// QuoteModelSnapshot is the model contract and effective sale price read under quote locks.
type QuoteModelSnapshot struct {
	ReleaseID       uuid.UUID
	ModelVersionID  uuid.UUID
	ProviderModelID string
	Region          string
	Modes           []string
	InputRoles      []string
	Limits          json.RawMessage
	ParamSchema     json.RawMessage
	Price           domain.PriceRuleVersion
}

// QuoteVersions contains the current facts used to determine quote freshness.
// A model can remain available when it has no effective price.
type QuoteVersions struct {
	ReleaseID      *uuid.UUID
	ModelVersionID *uuid.UUID
	PriceVersionID *uuid.UUID
}

// ManagedQuoteRelease is the matched release and its pool eligibility.
type ManagedQuoteRelease struct {
	ID         uuid.UUID
	AllowsPool bool
}

// FrozenSale identifies exactly the published offer a quote used.
// PoolVersionID is present only for quotes that froze a route pool.
type FrozenSale struct {
	ReleaseID      uuid.UUID
	PoolVersionID  uuid.UUID
	ModelVersionID uuid.UUID
	PriceVersionID *uuid.UUID
	Capability     string
	Mode           string
	AllowOverseas  bool
}
