package application

import "github.com/google/uuid"

// ShotFieldDecision is the durable outcome of the author's decision on a single proposal.
type ShotFieldDecision struct {
	ProposalID      uuid.UUID `json:"proposal_id"`
	Status          string    `json:"status" enums:"pending,adopted,discarded"`
	ContentRevision *string   `json:"content_revision,omitempty"`
	CommitSeq       *string   `json:"commit_seq,omitempty"`
}
