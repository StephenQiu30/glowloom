package domain

import (
	"strings"

	"github.com/google/uuid"
)

// Validate checks the stable request fields before any state is read.
func (in DecisionInput) Validate() error {
	if in.RequestID == uuid.Nil || in.ExpectedAuthorizationRevision < 1 {
		return ErrInvalid
	}
	switch in.Action {
	case "approve", "reject", "pause", "resume", "stop":
		return nil
	case "steer", "follow_up":
		if strings.TrimSpace(in.Content) == "" {
			return ErrInvalid
		}
		return nil
	default:
		return ErrInvalid
	}
}

// Decide derives a new decision from locked authority after idempotency lookup.
// The caller must verify the proposal before persisting an approval.
func (a Authority) Decide(in DecisionInput, id uuid.UUID) (Decision, error) {
	if in.Validate() != nil || id == uuid.Nil {
		return Decision{}, ErrInvalid
	}
	if a.Terminal {
		return Decision{}, ErrTerminal
	}
	if a.AuthorizationRevision != in.ExpectedAuthorizationRevision {
		return Decision{}, ErrConflict
	}
	if in.Action == "resume" && (!a.Barrier || a.Current == nil || a.Current.Action != "pause") {
		return Decision{}, ErrBlocked
	}
	d := Decision{DecisionID: id, RootRunID: a.RootRunID, SessionID: a.SessionID, AuthorizationRevision: a.AuthorizationRevision + 1, Action: in.Action, ContentHash: ContentHash(in), Scope: a.Scope}
	if in.Action == "approve" {
		d.ProposalID = &in.ProposalID
		d.CandidateHash = in.CandidateHash
	}
	return d, nil
}

// Validate rejects incomplete or non-final delivery acknowledgments.
func (in AppliedReceipt) Validate() error {
	if in.ReceiptID == uuid.Nil || in.DecisionID == uuid.Nil || in.AuthorizationRevision < 1 || in.ExecutionRevision < 0 || (in.Status != "applied" && in.Status != "superseded") {
		return ErrInvalid
	}
	return nil
}

// CheckRevision applies to the first acknowledgment only. Replays must match
// the previously stored receipt even if the authority has advanced since.
func (in AppliedReceipt) CheckRevision(current int64) error {
	if err := in.Validate(); err != nil {
		return err
	}
	if in.Status == "applied" && in.AuthorizationRevision != current || in.Status == "superseded" && in.AuthorizationRevision >= current {
		return ErrConflict
	}
	return nil
}
