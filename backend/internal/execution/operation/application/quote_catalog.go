package application

import (
	"context"
	"time"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
)

// QuoteCatalog supplies catalog facts inside the caller's authorized quote transaction.
type QuoteCatalog interface {
	LockCapabilityDefault(ctx context.Context, capability string) (string, error)
	LockEditorQuoteModel(ctx context.Context, versionID uuid.UUID) (catalog.QuoteModelIdentity, error)
	LockQuoteModel(ctx context.Context, modelKey, capability, mode string, allowOverseas bool, at time.Time) (catalog.QuoteModelSnapshot, error)
	LockQuoteVersions(ctx context.Context, quotedVersion uuid.UUID, capability, mode string, allowOverseas bool, at time.Time) (catalog.QuoteVersions, error)
	LockTrialQuoteModel(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (catalog.QuoteModelIdentity, catalog.QuoteModelSnapshot, error)
	LockManagedQuoteRelease(ctx context.Context, modelVersionID uuid.UUID, priceVersionID *uuid.UUID) (*catalog.ManagedQuoteRelease, error)
	QuotePoolVersion(ctx context.Context, releaseID uuid.UUID) (uuid.UUID, error)
	FrozenSaleAvailable(ctx context.Context, sale catalog.FrozenSale) (bool, error)
	CommercialPriceReady(ctx context.Context, priceID *uuid.UUID) (bool, error)
	LockTrialOffer(ctx context.Context, releaseID uuid.UUID, modelVersionID, priceVersionID *uuid.UUID, currency string, maxMicros int64) (bool, error)
	LockTrialVersions(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (catalog.QuoteVersions, error)
}
