// Package postgres persists organization scoped project records.
package postgres

import (
	"context"
	"errors"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	"github.com/google/uuid"
	"gorm.io/gorm"

	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
)

var (
	// ErrProjectNotFound hides projects outside the current organization.
	ErrProjectNotFound = workspacesource.ErrProjectNotFound
	// ErrStylePresetNotFound hides unavailable presets outside the current scope.
	ErrStylePresetNotFound = workspacesource.ErrStylePresetNotFound
	// ErrStylePresetMismatch means a visible preset does not match the project style.
	ErrStylePresetMismatch = workspacesource.ErrStylePresetMismatch
	// ErrBudgetNotFound hides budgets outside the current project scope.
	ErrBudgetNotFound = errors.New("budget not found")
	// ErrUnavailable means the store was constructed without a database handle.
	ErrUnavailable = errors.New("workspace store unavailable")
)

// Store keeps project persistence behind an explicitly injected database handle.
type Store struct {
	db             *gorm.DB
	scopes         RequestScopeFactory
	work           ProjectWorkFactory
	cover          ProjectCoverFactory
	shotExists     func(context.Context, uuid.UUID, uuid.UUID) (bool, error)
	fixtureCanvas  func(*gorm.DB, uuid.UUID, uuid.UUID, string) error
	assetSeed      *canvas.AssetSeed
	creationCanvas func(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (bool, error)
}

// NewStore has no request authority and fails closed for project requests.
// NewScopedStore must be used by content consumers.
func NewStore(db *gorm.DB) *Store { return &Store{db: db} }

// WithAssetSeed persists the seed with the pending project before dispatch.
func (s *Store) WithAssetSeed(seed canvas.AssetSeed) *Store {
	bound := *s
	bound.fixtureCanvas = nil
	bound.assetSeed = &seed
	return &bound
}

// WithFixtureCanvas supports single-transaction integration fixtures.
func (s *Store) WithFixtureCanvas(f func(*gorm.DB, uuid.UUID, uuid.UUID, string) error) *Store {
	bound := *s
	bound.fixtureCanvas = f
	return &bound
}

// WithShotReader resolves storyboard identities in the owning Canvas service.
func (s *Store) WithShotReader(reader func(context.Context, uuid.UUID, uuid.UUID) (bool, error)) *Store {
	bound := *s
	bound.shotExists = reader
	return &bound
}

// WithCreationCanvasCheck resolves recovered documents in the owning service.
func (s *Store) WithCreationCanvasCheck(check func(ctx context.Context, projectID, scopeID, canvasID uuid.UUID) (bool, error)) *Store {
	bound := *s
	bound.creationCanvas = check
	return &bound
}
