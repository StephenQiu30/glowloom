package application

import (
	"time"

	"github.com/google/uuid"
)

// WalletView is the authenticated creation scope's balance and movement page.
type WalletView struct {
	Enabled           bool          `json:"enabled"`
	Version           int64         `json:"version"`
	Payer             string        `json:"payer"`
	GeneralCredits    string        `json:"general_credits"`
	RestrictedCredits string        `json:"restricted_credits"`
	HeldCredits       string        `json:"held_credits"`
	RedeemedToday     string        `json:"redeemed_today"`
	HistoryAvailable  bool          `json:"history_available"`
	Member            *WalletMember `json:"member,omitempty"`
	Entries           []WalletEntry `json:"entries"`
	NextCursor        *uuid.UUID    `json:"next_cursor,omitempty"`
}

// WalletMember is the current actor's cumulative use, independent of the calendar.
type WalletMember struct {
	Available string  `json:"available" binding:"required"`
	Spent     string  `json:"spent" binding:"required"`
	Held      string  `json:"held" binding:"required"`
	Ceiling   *string `json:"ceiling,omitempty"`
	Paused    bool    `json:"paused" binding:"required"`
}

// WalletBalance is the versioned, cacheable balance projection for a scope.
type WalletBalance struct {
	Enabled           bool   `json:"enabled"`
	Version           int64  `json:"version"`
	GeneralCredits    string `json:"general_credits"`
	RestrictedCredits string `json:"restricted_credits"`
	HeldCredits       string `json:"held_credits"`
	RedeemedToday     string `json:"redeemed_today"`
}

// WalletEntry is one immutable movement. RequestCharge is the current
// snapshot of the request linked to this historical movement.
type WalletEntry struct {
	ID            uuid.UUID            `json:"id"`
	Kind          string               `json:"kind"`
	Credits       string               `json:"credits"`
	Source        string               `json:"source"`
	Capability    string               `json:"capability,omitempty"`
	ModelKey      *string              `json:"model_key,omitempty"`
	OperationID   *uuid.UUID           `json:"operation_id,omitempty"`
	GrantOrderID  *uuid.UUID           `json:"grant_order_id,omitempty"`
	RequestCharge *WalletRequestCharge `json:"request_charge,omitempty"`
	ExpiresAt     *time.Time           `json:"expires_at,omitempty"`
	CreatedAt     time.Time            `json:"created_at"`
}

// WalletRequestCharge exposes only customer credits, without supplier cost.
type WalletRequestCharge struct {
	State    string `json:"state" binding:"required"`
	Reserved string `json:"reserved" binding:"required"`
	Held     string `json:"held" binding:"required"`
	Charged  string `json:"charged" binding:"required"`
	Released string `json:"released" binding:"required"`
}

// WalletDemand is a server-priced item in confirmation order.
type WalletDemand struct {
	Micros               int64
	ModelKey             string
	CommercialPriceReady bool
	ReusedResult         bool
}

// PersonalCreditActivity is a calendar-year projection of the owner's settled spend in Shanghai time.
type PersonalCreditActivity struct {
	Year      int         `json:"year" binding:"required"`
	FirstYear int         `json:"first_year" binding:"required"`
	Today     string      `json:"today" binding:"required"`
	Days      []CreditDay `json:"days" binding:"required"`
}

// CreditDay records the settled personal credits for one local calendar day.
type CreditDay struct {
	Day     string `json:"day" binding:"required"`
	Credits string `json:"credits" binding:"required"`
}
