package domain

import billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"

// Credits uses the wallet's rounding and overflow policy for the aggregate sale.
func Credits(cnyMicros int64) (int64, error) {
	rounded, err := billingdomain.WholeCreditMicros(cnyMicros)
	if err != nil {
		return 0, ErrInvalid
	}
	return rounded / billingdomain.MicrosPerCredit, nil
}

// CaptureAmounts separates the supplier-evidenced sale from the amount that
// the payer authorized. Only Extra needs a new funds and budget check.
type CaptureAmounts struct {
	Due, Charged, Extra, Released, Overage int64
}

// Capture rounds the aggregate sale once. The original hold plus any authorized
// supplement must always equal the actual debit plus the released balance.
func Capture(held, authorized, saleMicros int64) (CaptureAmounts, error) {
	if held < 0 || authorized < held || authorized > billingdomain.MaxWholeCredits {
		return CaptureAmounts{}, ErrInvalid
	}
	due, err := Credits(saleMicros)
	if err != nil {
		return CaptureAmounts{}, err
	}
	charge := min(due, authorized)
	return CaptureAmounts{Due: due, Charged: charge, Extra: max(charge-held, 0), Released: max(held-charge, 0), Overage: due - charge}, nil
}

// AuthorizedCredits is the maximum sale approved by this call. Estimates
// can be supplemented only for a metered quote with a published upper bound.
func (c Call) AuthorizedCredits() (int64, error) {
	held, err := c.ReservationCredits()
	if err != nil {
		return 0, err
	}
	if held < 0 || held > c.Limit || c.Limit > billingdomain.MaxWholeCredits {
		return 0, ErrInvalid
	}
	if c.MediaEstimate != nil && c.MediaEstimate.Variable && c.MediaEstimate.Kind == "estimate" {
		if release := c.Model.Release; release != nil {
			// Authorization follows the accepted estimate and its approved
			// supplement, never the most expensive configuration in the catalog.
			if release.MaxSupplementCredits < 0 || release.MaxSupplementCredits > billingdomain.MaxWholeCredits {
				return 0, ErrInvalid
			}
			return min(c.Limit, held+release.MaxSupplementCredits), nil
		}
		return c.Limit, nil
	}
	return held, nil
}
