package application

import "github.com/google/uuid"

// AssetDraft is a preview of the live text of one delivered candidate.
// The confirmed version remains pinned if the author later edits the card.
type AssetDraft struct {
	// ScriptOwnerConflict leaves a generic prop for review without exposing other episodes.
	ScriptOwnerConflict bool `json:"script_owner_conflict,omitempty"`
	// ScriptEvidence is an exact excerpt available for automatic adoption.
	ScriptEvidence       string     `json:"script_evidence,omitempty"`
	ScriptEvidenceDigest string     `json:"script_evidence_digest,omitempty"`
	NodeID               uuid.UUID  `json:"node_id"`
	CanvasID             uuid.UUID  `json:"canvas_id"`
	Kind                 string     `json:"kind"`
	Name                 string     `json:"name"`
	Description          string     `json:"description"`
	Digest               string     `json:"digest"`
	EntryID              *uuid.UUID `json:"entry_id,omitempty"`
	VersionID            *uuid.UUID `json:"version_id,omitempty"`
	Revision             int64      `json:"revision,omitempty"`
	AdoptedDigest        string     `json:"adopted_digest,omitempty"`
}

// AssetDraftDecision contains no client-defined character or provenance.
type AssetDraftDecision struct {
	// ScriptEvidenceDigest opts a new definition into a server-verified quotation.
	ScriptEvidenceDigest string `json:"script_evidence_digest,omitempty"`
	// LookSplitSetID opts a new character into looks derived from the verified book.
	LookSplitSetID   *uuid.UUID `json:"look_split_set_id,omitempty"`
	Digest           string     `json:"digest"`
	TargetID         *uuid.UUID `json:"target_id,omitempty"`
	ExpectedRevision int64      `json:"expected_revision"`
}
