package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// LegacyReservation is the original hold and its immutable ledger evidence.
type LegacyReservation struct {
	ID           uuid.UUID           `json:"id"`
	ProjectID    uuid.UUID           `json:"project_id"`
	OperationID  uuid.UUID           `json:"operation_id"`
	AmountMicros int64               `json:"amount_micros"`
	Status       string              `json:"status"`
	ClosedAt     *time.Time          `json:"closed_at,omitempty"`
	Ledger       []LegacyLedgerEntry `json:"ledger" gorm:"-"`
}

// LegacyLedgerEntry is a posting relevant to the operation's reserve and settlement.
type LegacyLedgerEntry struct {
	EntryType    string `json:"entry_type"`
	AmountMicros int64  `json:"amount_micros"`
}

// ReadLegacyReservations reads only Billing-owned rows referenced by the operation.
func ReadLegacyReservations(tx *gorm.DB, operationID, reservationID uuid.UUID) ([]LegacyReservation, error) {
	var reservations []LegacyReservation
	if err := tx.Table("billing.reservation").Where("is_delete = ?", false).
		Where(tx.Where("operation_id = ?", operationID).Or("id = ?", reservationID)).
		Select("id", "project_id", "operation_id", "amount_micros", "status", "closed_at").
		Order("id").Find(&reservations).Error; err != nil {
		return nil, err
	}
	for i := range reservations {
		r := &reservations[i]
		r.Ledger = make([]LegacyLedgerEntry, 0)
		if err := tx.Table("billing.ledger_entry").Where(map[string]any{
			"operation_id": operationID, "project_id": r.ProjectID, "is_delete": false,
		}).Select("entry_type", "amount_micros").Order("create_time, id").Find(&r.Ledger).Error; err != nil {
			return nil, err
		}
	}
	return reservations, nil
}
