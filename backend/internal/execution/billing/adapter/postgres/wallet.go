package postgres

import (
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

type walletLot struct {
	ID              uuid.UUID
	ModelKey        *string
	AvailableMicros int64
	Version         int64
}

// holdWallet follows the existing project budget lock. Every writer of a
// scope's lots takes its account lock before reading or changing a lot.
func holdWallet(tx *gorm.DB, input application.ReserveInput, reservationID uuid.UUID) error {
	if input.AmountMicros == 0 && input.ReusedResult {
		return nil
	}
	payer, err := walletPayerForReserve(tx, input)
	if err != nil {
		return err
	}
	if payer == uuid.Nil {
		if input.AmountMicros > 0 {
			return domain.ErrWalletInsufficient
		}
		return nil
	}
	if payer != input.Actor.ScopeID {
		return domain.ErrWalletPayerChanged
	}
	if !input.CommercialPriceReady {
		return domain.ErrWalletPriceUnavailable
	}
	if input.AmountMicros == 0 {
		return nil
	}
	if err := lockWallet(tx, payer); err != nil {
		return err
	}
	lots, err := availableWalletLots(tx, payer)
	if err != nil {
		return err
	}
	if err := tx.Create(&walletHoldRecord{
		ReservationID: reservationID,
		ScopeID:       payer,
	}).Error; err != nil {
		return err
	}
	remaining := input.AmountMicros
	for index, lot := range lots {
		if lot.ModelKey != nil && (input.ModelKey == nil || *lot.ModelKey != *input.ModelKey) {
			continue
		}
		amount := min(remaining, lot.AvailableMicros)
		if err := changeLotBalance(tx, lot.ID, -amount); err != nil {
			return err
		}
		if err := tx.Create(&walletAllocationRecord{
			ReservationID: reservationID,
			ScopeID:       payer,
			LotID:         lot.ID,
			Ordinal:       index + 1,
			AmountMicros:  amount,
		}).Error; err != nil {
			return err
		}
		if err := walletEntry(tx, payer, lot.ID, reservationID, "hold", amount, input.OccurredAt); err != nil {
			return err
		}
		remaining -= amount
		if remaining == 0 {
			return nil
		}
	}
	return domain.ErrWalletInsufficient
}

func walletPayer(tx *gorm.DB, projectID uuid.UUID) (uuid.UUID, error) {
	var payer struct {
		ScopeID, OwnerScopeID uuid.UUID
	}
	read := tx.Table("workspace.project AS p").
		Select("coalesce(w.scope_id, a.scope_id) AS scope_id, p.owner_scope_id").
		Joins("LEFT JOIN billing.project_wallet AS w ON w.project_id = p.id").
		Joins("LEFT JOIN billing.wallet_account AS a ON a.scope_id = p.owner_scope_id").
		Where("p.id = ? AND NOT p.is_delete AND coalesce(w.scope_id, a.scope_id) IS NOT NULL", projectID).
		Scan(&payer)
	if read.Error != nil || read.RowsAffected == 0 {
		return uuid.Nil, read.Error
	}
	if payer.ScopeID != payer.OwnerScopeID {
		return uuid.Nil, domain.ErrWalletPayerChanged
	}
	return payer.ScopeID, nil
}

func availableWalletLots(tx *gorm.DB, scope uuid.UUID) ([]walletLot, error) {
	var lots []walletLot
	err := tx.Table("billing.wallet_lot").
		Select("id, available_micros, model_key, version").
		Where("scope_id = ? AND available_micros > 0 AND (expires_at IS NULL OR expires_at > clock_timestamp())", scope).
		Order("expires_at NULLS LAST, CASE source_kind WHEN 'promotional' THEN 0 WHEN 'expiry_return' THEN 0 WHEN 'subscription' THEN 1 ELSE 2 END, id").
		Scan(&lots).Error
	return lots, err
}

// CheckWalletQuoteInTransaction simulates the same lot order as confirmation.
// The caller has already checked project access; confirmation still takes locks.
func (s *Store) CheckWalletQuoteInTransaction(tx *gorm.DB, projectID uuid.UUID, items []application.WalletDemand, sourceScope ...uuid.UUID) error {
	owner, err := readRuntimeOwner(tx)
	if err != nil {
		return err
	}
	var scope uuid.UUID
	if owner == "execution" {
		if len(sourceScope) != 1 {
			return domain.ErrWalletPayerChanged
		}
		scope, err = localWalletPayer(tx, projectID, sourceScope[0])
	} else {
		scope, err = walletPayer(tx, projectID)
	}
	if err != nil {
		return err
	}
	if scope == uuid.Nil {
		for _, item := range items {
			if item.Micros > 0 {
				return domain.ErrWalletInsufficient
			}
		}
		return nil
	}
	lots, err := availableWalletLots(tx, scope)
	if err != nil {
		return err
	}
	for _, item := range items {
		if item.Micros == 0 && item.ReusedResult {
			continue
		}
		if !item.CommercialPriceReady {
			return domain.ErrWalletPriceUnavailable
		}
		remaining := item.Micros
		for i := range lots {
			if lots[i].ModelKey != nil && *lots[i].ModelKey != item.ModelKey {
				continue
			}
			amount := min(remaining, lots[i].AvailableMicros)
			lots[i].AvailableMicros -= amount
			remaining -= amount
			if remaining == 0 {
				break
			}
		}
		if remaining != 0 {
			return domain.ErrWalletInsufficient
		}
	}
	return nil
}

func lockWallet(tx *gorm.DB, scope uuid.UUID) error {
	_, err := advanceWalletVersion(tx, scope)
	return err
}

func changeLotBalance(tx *gorm.DB, lot uuid.UUID, delta int64) error {
	var current walletLot
	if err := tx.Table("billing.wallet_lot").
		Select("id, available_micros, version").
		Where("id = ?", lot).
		Scan(&current).Error; err != nil {
		return err
	}
	if current.ID == uuid.Nil || delta > 0 && current.AvailableMicros > math.MaxInt64-delta || delta < 0 && (delta == math.MinInt64 || current.AvailableMicros < -delta) {
		return ErrSettlementConflict
	}
	return setLotAvailableCAS(tx, current, current.AvailableMicros+delta)
}

func walletEntry(tx *gorm.DB, scope, lot, reservation uuid.UUID, kind string, amount int64, at time.Time) error {
	return tx.Select("scope_id", "lot_id", "reservation_id", "kind", "amount_micros", "created_at").
		Create(&walletEntryRecord{
			ScopeID:       scope,
			LotID:         lot,
			ReservationID: &reservation,
			Kind:          kind,
			AmountMicros:  amount,
			CreatedAt:     at.UTC(),
		}).Error
}

// settleWallet uses only the original allocation, including when the project
// has changed owner or a lot has expired since confirmation.
func settleWallet(tx *gorm.DB, reservation domain.Reservation, charge int64, at time.Time) error {
	var hold struct{ ScopeID uuid.UUID }
	row := tx.Table("billing.wallet_hold").
		Select("scope_id").
		Where("reservation_id = ?", reservation.ID).
		Scan(&hold)
	if row.Error != nil || row.RowsAffected == 0 {
		return row.Error
	}
	scope := hold.ScopeID
	if err := lockWallet(tx, scope); err != nil {
		return err
	}
	var allocations []struct {
		LotID        uuid.UUID
		AmountMicros int64
		ExpiresAt    *time.Time
		RootLotID    *uuid.UUID
	}
	if err := tx.Table("billing.wallet_allocation AS a").
		Select("a.lot_id, a.amount_micros, l.expires_at, l.root_lot_id").
		Joins("JOIN billing.wallet_lot AS l ON l.id = a.lot_id").
		Where("a.reservation_id = ?", reservation.ID).
		Order("a.ordinal").
		Scan(&allocations).Error; err != nil {
		return err
	}
	remaining, allocated := charge, reservation.AmountMicros
	expired := make(map[uuid.UUID]int64)
	for _, a := range allocations {
		if a.AmountMicros <= 0 || a.AmountMicros > allocated {
			return ErrSettlementConflict
		}
		allocated -= a.AmountMicros
		used := min(remaining, a.AmountMicros)
		remaining -= used
		if used > 0 {
			if err := walletEntry(tx, scope, a.LotID, reservation.ID, "redeem", used, at); err != nil {
				return err
			}
		}
		unused := a.AmountMicros - used
		if unused == 0 {
			continue
		}
		if a.ExpiresAt == nil || at.Before(*a.ExpiresAt) {
			if err := changeLotBalance(tx, a.LotID, unused); err != nil {
				return err
			}
			if err := walletEntry(tx, scope, a.LotID, reservation.ID, "release", unused, at); err != nil {
				return err
			}
			continue
		}
		root := a.LotID
		if a.RootLotID != nil {
			root = *a.RootLotID
		}
		if err := walletEntry(tx, scope, a.LotID, reservation.ID, "expire", unused, at); err != nil {
			return err
		}
		expired[root] += unused
	}
	if allocated != 0 || remaining != 0 {
		return ErrSettlementConflict
	}
	for root, amount := range expired {
		if err := restoreExpiredWalletHold(tx, scope, root, reservation.ID, amount, at); err != nil {
			return err
		}
	}
	return nil
}

func restoreExpiredWalletHold(tx *gorm.DB, scope, root, reservation uuid.UUID, amount int64, at time.Time) error {
	if err := tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "root_lot_id"}},
		DoNothing: true,
	}).Create(&walletExpiryGraceRecord{
		RootLotID: root,
		ExpiresAt: at.Add(7 * 24 * time.Hour),
	}).Error; err != nil {
		return err
	}
	var deadline time.Time
	if err := tx.Table("billing.wallet_expiry_grace").
		Select("expires_at").
		Where("root_lot_id = ?", root).
		Scan(&deadline).Error; err != nil {
		return err
	}
	if !deadline.After(at) {
		return nil
	}
	lot := uuid.New()
	restored, err := insertWalletReturnLot(tx, lot, scope, reservation, amount, deadline, root, at)
	if err != nil {
		return fmt.Errorf("restore expired wallet hold: %w", err)
	}
	if restored == nil || *restored != lot {
		return ErrSettlementConflict
	}
	return walletEntry(tx, scope, lot, reservation, "restore", amount, at)
}
