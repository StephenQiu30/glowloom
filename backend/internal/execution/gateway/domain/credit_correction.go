package domain

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// ErrSettlementMissing means there is no verifiable positive debit for this reference.
var ErrSettlementMissing = errors.New("no charged settlement for reference")

// ErrCorrectionConflict prevents a second credit or a correction without complete budget evidence.
var ErrCorrectionConflict = errors.New("credit correction unavailable")

// CreditCorrectionRequest binds confirmation to the immutable entry reviewed by the operator.
// The original ledger determines the amount, payer, initiating member and budgets.
type CreditCorrectionRequest struct {
	SettlementID uuid.UUID `json:"settlement_id" binding:"required"`
	Reason       string    `json:"reason" binding:"required"`
}

// Normalize rejects empty and unsafe audit data before a wallet can be changed.
func (in CreditCorrectionRequest) Normalize() (CreditCorrectionRequest, error) {
	in.Reason = strings.TrimSpace(in.Reason)
	if n := utf8.RuneCountInString(in.Reason); n < 5 || n > 500 || strings.ContainsRune(in.Reason, 0) || in.SettlementID == uuid.Nil {
		return CreditCorrectionRequest{}, ErrInvalid
	}
	return in, nil
}

// CreditSettlement is a financial receipt only. It never includes user inputs or generated content.
type CreditSettlement struct {
	RequestID    uuid.UUID  `json:"request_id" binding:"required"`
	SettlementID uuid.UUID  `json:"settlement_id" binding:"required"`
	ScopeID      uuid.UUID  `json:"scope_id" binding:"required"`
	Payer        string     `json:"payer" binding:"required" enums:"personal,team"`
	Label        string     `json:"label" binding:"required"`
	ActorID      uuid.UUID  `json:"actor_id" binding:"required"`
	Credits      int64      `json:"credits" binding:"required"`
	SettledAt    time.Time  `json:"settled_at" binding:"required"`
	CanCorrect   bool       `json:"can_correct" binding:"required"`
	CorrectedAt  *time.Time `json:"corrected_at,omitempty"`
	CorrectionID *uuid.UUID `json:"correction_id,omitempty"`
	OperatorID   *uuid.UUID `json:"operator_id,omitempty"`
	Reason       string     `json:"reason,omitempty"`
}
