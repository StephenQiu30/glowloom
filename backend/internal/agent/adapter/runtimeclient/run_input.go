package runtimeclient

import "github.com/google/uuid"

// RunInput cannot change tools, budget, reference scope or approval state.
type RunInput struct {
	RequestID  uuid.UUID `json:"request_id" binding:"required"`
	Attempt    uuid.UUID `json:"attempt" binding:"required"`
	Mode       string    `json:"mode" binding:"required" enums:"steer,follow_up"`
	Content    string    `json:"content" binding:"required"`
	ReplayOnly bool      `json:"-"`
}

// RunInputReceipt acknowledges durable enqueue only. The event stream confirms inclusion.
type RunInputReceipt struct {
	RunID     string `json:"run_id" binding:"required"`
	RequestID string `json:"request_id" binding:"required"`
	Attempt   string `json:"attempt" binding:"required"`
	Sequence  int64  `json:"sequence" binding:"required"`
}

// RunInputWithdrawal addresses one existing entry without resubmitting text.
type RunInputWithdrawal struct {
	RequestID  uuid.UUID `json:"request_id" binding:"required"`
	Attempt    uuid.UUID `json:"attempt" binding:"required"`
	ReplayOnly bool      `json:"-"`
}

// RunInputWithdrawalReceipt identifies the persisted withdrawal event, including on replay.
type RunInputWithdrawalReceipt struct {
	RunInputReceipt
	Withdrawn bool `json:"withdrawn" binding:"required"`
}
