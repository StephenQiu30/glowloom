package application

import (
	"context"
	"time"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
)

// QuoteCatalog locks catalog facts in the caller's authorized quote transaction.
type QuoteCatalog interface {
	LockCapabilityDefault(ctx context.Context, capability string) (string, error)
	LockEditorQuoteModel(ctx context.Context, versionID uuid.UUID) (catalog.QuoteModelIdentity, error)
	LockQuoteModel(ctx context.Context, modelKey, capability, mode string, allowOverseas bool, at time.Time) (catalog.QuoteModelSnapshot, error)
	LockQuoteVersions(ctx context.Context, quotedVersion uuid.UUID, capability, mode string, allowOverseas bool, at time.Time) (catalog.QuoteVersions, error)
	LockTrialQuoteModel(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (catalog.QuoteModelIdentity, catalog.QuoteModelSnapshot, error)
}
