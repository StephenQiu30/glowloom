package evidence

import (
	"errors"

	"github.com/google/uuid"
)

var (
	// ErrSourceMissing hides assets outside the authorized project library.
	ErrSourceMissing = errors.New("project text source not found")
	// ErrSourceConflict reports a changed revision or an invalid transition.
	ErrSourceConflict = errors.New("project text source changed")
)

// RegisterText selects a particular revision of a project-library text item.
type RegisterText struct {
	AssetID       uuid.UUID `json:"asset_id" binding:"required"`
	AssetRevision int64     `json:"asset_revision" binding:"required"`
}

// TextTransition applies to the known source revision and current candidate.
type TextTransition struct {
	VersionID        uuid.UUID `json:"version_id,omitempty"`
	ExpectedRevision int64     `json:"expected_revision" binding:"required"`
}

// TextSource identifies both the candidate being processed and the published version.
type TextSource struct {
	ID                 uuid.UUID  `json:"id" binding:"required"`
	AssetID            uuid.UUID  `json:"asset_id" binding:"required"`
	CandidateVersionID uuid.UUID  `json:"candidate_version_id" binding:"required"`
	PublishedVersionID *uuid.UUID `json:"published_version_id,omitempty"`
	Revision           int64      `json:"revision" binding:"required"`
	AssetRevision      int64      `json:"asset_revision" binding:"required"`
	Title              string     `json:"title" binding:"required"`
	Status             string     `json:"status" binding:"required"`
	Failure            string     `json:"failure,omitempty"`
}

// TextFilter pages by a stable source identity within the authorized project.
type TextFilter struct {
	After  uuid.UUID
	Status string
	Limit  int
}

// TextPage includes a cursor only when additional visible sources exist.
type TextPage struct {
	Items []TextSource `json:"items" binding:"required"`
	Next  *uuid.UUID   `json:"next_cursor,omitempty"`
}
