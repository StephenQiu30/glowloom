package evidence

import (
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
