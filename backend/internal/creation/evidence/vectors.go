package evidence

import (
	"context"

	"github.com/google/uuid"
)

// VectorScope pins one project's index generation and embedding representation.
type VectorScope struct {
	OrgID      uuid.UUID `json:"org_id"`
	ProjectID  uuid.UUID `json:"project_id"`
	Generation uuid.UUID `json:"generation"`
	ReleaseID  uuid.UUID `json:"release_id"`
	Profile    string    `json:"profile"`
}

// VectorIndex stores derived vectors. Returned IDs must be resolved against live evidence.
type VectorIndex interface {
	Upsert(context.Context, VectorScope, uuid.UUID, string, []float32) error
	Search(context.Context, VectorScope, []string, []float32) ([]uuid.UUID, error)
	Delete(context.Context, uuid.UUID) error
}
