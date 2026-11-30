package domain

import (
	"github.com/google/uuid"
)

// InputOwner identifies the persistent submission slot for a draft or canvas node.
type InputOwner struct {
	Kind     string
	DraftID  uuid.UUID
	CanvasID uuid.UUID
	NodeID   uuid.UUID
}

// Valid checks that only the identifiers for the selected owner kind are present.
func (o InputOwner) Valid() bool {
	switch o.Kind {
	case "prompt_draft":
		return o.DraftID != uuid.Nil && o.CanvasID == uuid.Nil && o.NodeID == uuid.Nil
	case "canvas_input":
		return o.DraftID == uuid.Nil && o.CanvasID != uuid.Nil && o.NodeID != uuid.Nil
	default:
		return false
	}
}

// Key is the persisted submission slot identity for this owner.
func (o InputOwner) Key() string {
	if o.Kind == "prompt_draft" {
		return "draft/" + o.DraftID.String()
	}
	return "canvas/" + o.CanvasID.String() + "/" + o.NodeID.String()
}

// InputSource selects a saved version, never an inline alternate generation intent.
type InputSource struct {
	Kind           string    `json:"kind"`
	DraftID        uuid.UUID `json:"draft_id,omitempty"`
	Revision       int64     `json:"revision,omitempty"`
	CanvasID       uuid.UUID `json:"canvas_id,omitempty"`
	NodeID         uuid.UUID `json:"node_id,omitempty"`
	CanvasRevision int64     `json:"canvas_revision,omitempty"`
	InputRevision  int64     `json:"input_revision,omitempty"`
}

// Valid checks mutually exclusive owner fields and positive revisions.
func (s InputSource) Valid() bool {
	if !s.Owner().Valid() {
		return false
	}
	if s.Kind == "prompt_draft" {
		return s.Revision > 0 && s.CanvasRevision == 0 && s.InputRevision == 0
	}
	return s.Revision == 0 && s.CanvasRevision > 0 && s.InputRevision > 0
}

// Owner returns the identity shared by all revisions of a saved input.
func (s InputSource) Owner() InputOwner {
	return InputOwner{Kind: s.Kind, DraftID: s.DraftID, CanvasID: s.CanvasID, NodeID: s.NodeID}
}
