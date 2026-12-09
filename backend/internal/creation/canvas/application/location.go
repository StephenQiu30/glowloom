package application

import (
	"context"
	"time"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Location contains only the authorized routing identity, never document content.
type Location struct {
	CanvasID  uuid.UUID `json:"canvas_id"`
	ProjectID uuid.UUID `json:"project_id"`
	ScopeID   uuid.UUID `json:"scope_id"`
}

// DocumentBinding contains the Canvas-owned metadata from the same read as its routing identity.
type DocumentBinding struct {
	Location
	Revision  int64
	CreatedAt time.Time
	UpdatedAt time.Time
}

// Locate resolves an existing link independently of the page's selected scope.
func (s *Service) Locate(ctx context.Context, actor identity.Principal, id uuid.UUID) (Location, error) {
	return s.store.Locate(ctx, actor, id)
}
