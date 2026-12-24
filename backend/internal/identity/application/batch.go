package application

import (
	"bytes"
	"slices"

	"github.com/google/uuid"
)

// BatchTarget binds the selection to the version the administrator reviewed.
type BatchTarget struct {
	ID        uuid.UUID `json:"id"`
	Revision  int64     `json:"expected_revision,string" swaggertype:"string"`
	RequestID uuid.UUID `json:"request_id,omitempty"`
}

// LockOrder validates the entire page before any writes and prevents inverse lock ordering.
func LockOrder(targets []BatchTarget) ([]BatchTarget, error) {
	if len(targets) == 0 || len(targets) > 100 {
		return nil, ErrInvalidGovernance
	}
	ordered := slices.Clone(targets)
	slices.SortFunc(ordered, func(a, b BatchTarget) int { return bytes.Compare(a.ID[:], b.ID[:]) })
	for i, t := range ordered {
		if t.ID == uuid.Nil || t.Revision < 1 || (i > 0 && ordered[i-1].ID == t.ID) {
			return nil, ErrInvalidGovernance
		}
	}
	return ordered, nil
}
