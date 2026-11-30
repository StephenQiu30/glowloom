package application

import (
	"context"
	"errors"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"
)

// ErrDraftNotFound hides missing and unauthorized draft identities.
var ErrDraftNotFound = errors.New("prompt_draft_not_found")

// DraftSnapshot is an atomic receipt, including metadata which is absent from InputHash.
type DraftSnapshot struct {
	DraftID   uuid.UUID    `json:"draft_id"`
	Revision  int64        `json:"revision"`
	DraftHash string       `json:"draft_hash"`
	InputHash string       `json:"input_hash"`
	Draft     domain.Draft `json:"draft"`
	UpdatedAt time.Time    `json:"updated_at"`
}

// DraftWrite contains complete intent, its owner and a conditional write identity.
type DraftWrite struct {
	ProjectID        uuid.UUID
	DraftID          uuid.UUID
	ExpectedRevision int64
	Key              uuid.UUID
	Draft            domain.Draft
}

// DraftPage is a bounded, caller-private discovery response.
type DraftPage struct {
	Items      []DraftSnapshot `json:"items"`
	NextCursor string          `json:"next_cursor,omitempty"`
}

// DraftAccess is the owning project authorization boundary.
type DraftAccess interface {
	AuthorizeDraft(context.Context, Actor, uuid.UUID, bool) error
}

// CanvasInput is the draft and derived subject pins read by the canvas owner.
type CanvasInput struct {
	Draft             domain.Draft
	SubjectReferences []domain.Reference
	ContentVersion    int64
}

// InputSnapshot carries the authorized draft and, for Canvas input, the locked
// node content version used to attach a generation result.
type InputSnapshot struct {
	Draft                domain.Draft
	TargetContentVersion *int64
}

// CanvasRevisionPolicy controls the document-level check for saved input.
type CanvasRevisionPolicy uint8

const (
	// MatchCanvasRevision requires the saved document and node input revisions.
	MatchCanvasRevision CanvasRevisionPolicy = iota
	// MatchInputRevision permits a newer document if the node input still matches.
	MatchInputRevision
)

// CanvasInputs reads current input facts in the already authorized project transaction.
type CanvasInputs interface {
	// ReadCanvasInput uses a validated source and retains owner locks.
	ReadCanvasInput(context.Context, uuid.UUID, domain.InputSource, CanvasRevisionPolicy) (CanvasInput, error)
	// CheckCanvasInputOwner uses a validated source to verify existence for recovery,
	// which remains available when the graph or its revisions change.
	CheckCanvasInputOwner(context.Context, uuid.UUID, domain.InputOwner) error
}

// UploadResolution contains no private upload metadata and is always reauthorized.
type UploadResolution struct {
	Found     bool                    `json:"found"`
	Source    *domain.ReferenceSource `json:"source,omitempty"`
	MediaKind string                  `json:"media_kind,omitempty"`
}

// DraftStore owns persistence, discovery and source validation.
type DraftStore interface {
	ResolveUpload(context.Context, Actor, uuid.UUID, uuid.UUID) (UploadResolution, error)
	ValidateFragment(context.Context, Actor, uuid.UUID, domain.Draft) error
	SaveDraft(context.Context, Actor, DraftWrite) (DraftSnapshot, error)
	ReadDraft(context.Context, Actor, uuid.UUID, uuid.UUID) (DraftSnapshot, error)
	ListDrafts(context.Context, Actor, uuid.UUID, string) (DraftPage, error)
}
