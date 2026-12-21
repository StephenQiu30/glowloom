package domain

import (
	"errors"
	"time"

	"github.com/google/uuid"
)

var (
	// ErrCreditChange indicates an invalid or inapplicable spending policy change.
	ErrCreditChange = errors.New("invalid member credit change")
	// ErrCreditRevision indicates that the operator reviewed an outdated policy.
	ErrCreditRevision = errors.New("member credit revision conflict")
)

// MemberCredit constrains use of one shared account. A nil ceiling is unlimited.
// Spent and Held are projections of immutable events, never balances to reset.
type MemberCredit struct {
	ActorID            uuid.UUID
	Revision           int64
	Ceiling            *int64
	Paused             bool
	Spent, Held, Today int64
}

// Available receives the already net account balance.
func (m MemberCredit) Available(balance int64) int64 {
	if m.Paused || m.Held < 0 || m.Spent < 0 {
		return 0
	}
	if m.Ceiling == nil {
		return balance
	}
	return min(balance, max(0, max(0, *m.Ceiling-m.Spent)-m.Held))
}

// CreditChange is scoped to both the target membership and the prior policy.
type CreditChange struct {
	CommandID, OperatorID, ActorID uuid.UUID
	Revision, MemberRevision       int64
	Action, Reason                 string
	Amount                         *int64
}

// Apply changes a cumulative ceiling without invalidating an accepted hold.
func (m MemberCredit) Apply(c CreditChange) (MemberCredit, error) {
	if m.Revision != c.Revision {
		return m, ErrCreditRevision
	}
	if c.ActorID != m.ActorID || c.OperatorID == c.ActorID || c.OperatorID == uuid.Nil ||
		c.CommandID == uuid.Nil || (c.Amount != nil) != (c.Action == "set" || c.Action == "add") {
		return m, ErrCreditChange
	}
	switch c.Action {
	case "set":
		if *c.Amount < 0 || *c.Amount > MaxWholeCredits {
			return m, ErrCreditChange
		}
		m.Ceiling = c.Amount
	case "add":
		if m.Ceiling == nil || *c.Amount <= 0 || *c.Amount > MaxWholeCredits-*m.Ceiling {
			return m, ErrCreditChange
		}
		total := *m.Ceiling + *c.Amount
		m.Ceiling = &total
	case "clear":
		if m.Ceiling == nil {
			return m, ErrCreditChange
		}
		m.Ceiling = nil
	case "pause", "resume":
		if (c.Action == "pause") == m.Paused {
			return m, ErrCreditChange
		}
		m.Paused = !m.Paused
	default:
		return m, ErrCreditChange
	}
	m.Revision++
	return m, nil
}

// TeamCreditPage includes the shared account only for team managers.
type TeamCreditPage struct {
	Available, Held int64
	Members         []MemberCredit
	Entries         []TeamCreditEntry
	Next            *uuid.UUID
}

// TeamCreditEntry represents a single immutable team ledger movement.
type TeamCreditEntry struct {
	ID, ActorID                           uuid.UUID
	RequestID, ProjectID                  *uuid.UUID
	Kind, Capability, State               string
	AvailableDelta, HeldDelta, SpentDelta int64
	CreatedAt                             time.Time
}

// TeamCreditFilter limits the manager’s ledger to a cursor page within a time range.
type TeamCreditFilter struct {
	ActorID, ProjectID, RequestID, Cursor uuid.UUID
	From, Until                           time.Time
	Limit                                 int
}
