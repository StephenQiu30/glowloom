package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const (
	creditCommandTopic       = "glowloom.billing.command"
	creditCommandResultTopic = "glowloom.billing.command_result"
	creditCommandColumns     = "id, scope_id, caller_id, idempotency_key_hash, request_hash, action, source_id, reference_id, amount_micros, expires_at, model_key, reason, status, result, created_at, updated_at"
)

type creditCommandRow = creditCommandRecord

type creditCommandEvent struct {
	EventID    uuid.UUID `json:"event_id"`
	EventType  string    `json:"event_type"`
	CommandID  uuid.UUID `json:"command_id"`
	ScopeID    uuid.UUID `json:"scope_id"`
	OccurredAt time.Time `json:"occurred_at"`
}

type creditCommandResultEvent struct {
	EventID    uuid.UUID       `json:"event_id"`
	EventType  string          `json:"event_type"`
	CommandID  uuid.UUID       `json:"command_id"`
	ScopeID    uuid.UUID       `json:"scope_id"`
	Status     string          `json:"status"`
	Result     json.RawMessage `json:"result,omitempty"`
	OccurredAt time.Time       `json:"occurred_at"`
}

// SubmitCreditCommand idempotently records a command and its Outbox event.
func (s *Store) SubmitCreditCommand(ctx context.Context, command application.CreditCommand) (application.CreditCommandReceipt, error) {
	now := time.Now().UTC()
	if err := command.Validate(now); err != nil {
		return application.CreditCommandReceipt{}, err
	}
	var receipt application.CreditCommandReceipt
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		receipt, err = submitCreditCommandTx(tx, command, now)
		return err
	})
	if err != nil {
		return application.CreditCommandReceipt{}, err
	}
	return receipt, nil
}

func submitCreditCommandTx(tx *gorm.DB, command application.CreditCommand, now time.Time) (application.CreditCommandReceipt, error) {
	if err := command.Validate(now); err != nil {
		return application.CreditCommandReceipt{}, err
	}
	keyDigest := sha256.Sum256([]byte(command.IdempotencyKey))
	keyHash := hex.EncodeToString(keyDigest[:])
	requestData, err := json.Marshal(struct {
		ScopeID     uuid.UUID                `json:"scope_id"`
		Action      application.CreditAction `json:"action"`
		SourceID    uuid.UUID                `json:"source_id"`
		ReferenceID *uuid.UUID               `json:"reference_id,omitempty"`
		Amount      int64                    `json:"amount_micros"`
		ExpiresAt   *time.Time               `json:"expires_at,omitempty"`
		ModelKey    *string                  `json:"model_key,omitempty"`
		Reason      string                   `json:"reason"`
	}{command.ScopeID, command.Action, command.SourceID, command.ReferenceID, command.AmountMicros, command.ExpiresAt, command.ModelKey, command.Reason})
	if err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("encode credit command digest: %w", err)
	}
	requestDigest := sha256.Sum256(requestData)
	requestHash := hex.EncodeToString(requestDigest[:])
	commandID, err := uuid.NewV7()
	if err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("create credit command ID: %w", err)
	}
	eventID, err := uuid.NewV7()
	if err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("create credit command event ID: %w", err)
	}
	walletScope, err := ensureWalletAccount(tx, command.ScopeID)
	if err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("ensure credit account: %w", err)
	}
	if walletScope != command.ScopeID {
		return application.CreditCommandReceipt{}, application.ErrInvalidCreditCommand
	}
	inserted := tx.Clauses(clause.OnConflict{DoNothing: true}).
		Select("id", "scope_id", "caller_id", "idempotency_key_hash", "request_hash", "action", "source_id",
			"reference_id", "amount_micros", "expires_at", "model_key", "reason", "status").
		Create(&creditCommandRecord{
			ID:                 commandID,
			ScopeID:            command.ScopeID,
			CallerID:           command.CallerID,
			IdempotencyKeyHash: keyHash,
			RequestHash:        requestHash,
			Action:             string(command.Action),
			SourceID:           command.SourceID,
			ReferenceID:        command.ReferenceID,
			AmountMicros:       command.AmountMicros,
			ExpiresAt:          command.ExpiresAt,
			ModelKey:           command.ModelKey,
			Reason:             command.Reason,
			Status:             "accepted",
		})
	if inserted.Error != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("accept credit command: %w", inserted.Error)
	}
	if inserted.RowsAffected == 0 {
		var existing creditCommandRow
		query := tx.Table("billing.credit_command").
			Select(creditCommandColumns).
			Where("caller_id = ? AND idempotency_key_hash = ?", command.CallerID, keyHash).
			Scan(&existing)
		if query.Error != nil {
			return application.CreditCommandReceipt{}, fmt.Errorf("read credit command idempotency receipt: %w", query.Error)
		}
		if query.RowsAffected == 0 {
			if command.Action == application.CreditCommit || command.Action == application.CreditRelease {
				query = tx.Table("billing.credit_command").
					Select(creditCommandColumns).
					Where("scope_id = ? AND action = ? AND reference_id = ?", command.ScopeID, string(command.Action), command.ReferenceID).
					Order("created_at").
					Limit(1).
					Scan(&existing)
			} else {
				query = tx.Table("billing.credit_command").
					Select(creditCommandColumns).
					Where("scope_id = ? AND action = ? AND source_id = ?", command.ScopeID, string(command.Action), command.SourceID).
					Order("created_at").
					Limit(1).
					Scan(&existing)
			}
			if query.Error != nil {
				return application.CreditCommandReceipt{}, fmt.Errorf("read credit source receipt: %w", query.Error)
			}
		}
		if query.RowsAffected == 0 {
			return application.CreditCommandReceipt{}, application.ErrCreditCommandConflict
		}
		if existing.ScopeID != command.ScopeID || existing.RequestHash != requestHash || existing.CallerID != command.CallerID {
			if existing.CallerID == command.CallerID && existing.IdempotencyKeyHash == keyHash {
				return application.CreditCommandReceipt{}, application.ErrCreditIdempotencyConflict
			}
			return application.CreditCommandReceipt{}, application.ErrCreditCommandConflict
		}
		return commandReceipt(existing), nil
	}
	event := creditCommandEvent{EventID: eventID, EventType: creditCommandTopic, CommandID: commandID, ScopeID: command.ScopeID, OccurredAt: now}
	payload, err := json.Marshal(event)
	if err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("encode credit command event: %w", err)
	}
	if err := exactlyOne(insertOutboxEvent(tx, eventID, creditCommandTopic, command.ScopeID.String(), payload)); err != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("queue accepted credit command: %w", err)
	}
	return application.CreditCommandReceipt{ID: commandID, ScopeID: command.ScopeID, Action: command.Action,
		Status: "accepted", SourceID: command.SourceID, ReferenceID: command.ReferenceID,
		AmountMicros: command.AmountMicros, CreatedAt: now, UpdatedAt: now}, nil
}

// ReadCreditCommand returns the receipt owned by the caller within one scope.
func (s *Store) ReadCreditCommand(ctx context.Context, callerID string, scopeID, commandID uuid.UUID) (application.CreditCommandReceipt, error) {
	var row creditCommandRow
	result := s.db.WithContext(ctx).Table("billing.credit_command").
		Select(creditCommandColumns).
		Where("id = ? AND caller_id = ? AND scope_id = ?", commandID, callerID, scopeID).
		Scan(&row)
	if result.Error != nil {
		return application.CreditCommandReceipt{}, fmt.Errorf("read credit command: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return application.CreditCommandReceipt{}, application.ErrCreditCommandNotFound
	}
	return commandReceipt(row), nil
}

// ProcessCreditCommand applies one accepted command and commits its ledger effects.
func (s *Store) ProcessCreditCommand(ctx context.Context, commandID uuid.UUID) error {
	if commandID == uuid.Nil {
		return application.ErrInvalidCreditCommand
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var command creditCommandRow
		row := tx.Table("billing.credit_command").
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Select(creditCommandColumns).
			Where("id = ?", commandID).
			Scan(&command)
		if row.Error != nil {
			return fmt.Errorf("lock credit command: %w", row.Error)
		}
		if row.RowsAffected == 0 {
			return application.ErrCreditCommandNotFound
		}
		if command.Status != "accepted" {
			return nil
		}
		version, err := advanceWalletVersion(tx, command.ScopeID)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		result, status, err := applyCreditCommand(tx, command, version, now)
		if err != nil {
			switch {
			case errors.Is(err, domain.ErrWalletInsufficient):
				status = "insufficient"
				result, err = json.Marshal(map[string]any{"code": "insufficient_credits", "account_version": version})
				if err != nil {
					return fmt.Errorf("encode insufficient credit receipt: %w", err)
				}
			case errors.Is(err, application.ErrCreditCommandConflict):
				status = "failed"
				result, err = json.Marshal(map[string]any{"code": "credit_command_conflict", "account_version": version})
				if err != nil {
					return fmt.Errorf("encode failed credit receipt: %w", err)
				}
			default:
				return err
			}
		}
		updated := tx.Model(&creditCommandRecord{}).
			Where("id = ? AND status = ?", commandID, "accepted").
			Updates(map[string]any{
				"status":     status,
				"result":     platformdb.JSONB(result),
				"updated_at": now,
			})
		if updated.Error != nil {
			return fmt.Errorf("complete credit command: %w", updated.Error)
		}
		if updated.RowsAffected != 1 {
			return application.ErrCreditCommandConflict
		}
		resultEventID, err := uuid.NewV7()
		if err != nil {
			return fmt.Errorf("create credit command result event ID: %w", err)
		}
		payload, err := json.Marshal(creditCommandResultEvent{EventID: resultEventID, EventType: creditCommandResultTopic, CommandID: command.ID,
			ScopeID: command.ScopeID, Status: status, Result: result, OccurredAt: now})
		if err != nil {
			return fmt.Errorf("encode credit command result event: %w", err)
		}
		if err := exactlyOne(insertOutboxEvent(tx, resultEventID, creditCommandResultTopic, command.ScopeID.String(), payload)); err != nil {
			return fmt.Errorf("queue credit command result: %w", err)
		}
		return nil
	})
}

func applyCreditCommand(tx *gorm.DB, command creditCommandRow, accountVersion int64, now time.Time) ([]byte, string, error) {
	var available int64
	if err := tx.Table("billing.wallet_lot").
		Select("COALESCE(sum(available_micros),0)").
		Where("scope_id = ? AND available_micros > 0 AND (expires_at IS NULL OR expires_at > ?)", command.ScopeID, now).
		Scan(&available).Error; err != nil {
		return nil, "", fmt.Errorf("read credit availability: %w", err)
	}
	switch command.Action {
	case string(application.CreditGrant):
		if command.ExpiresAt == nil || !command.ExpiresAt.After(now) {
			return nil, "", application.ErrCreditCommandConflict
		}
		lotID, err := uuid.NewV7()
		if err != nil {
			return nil, "", fmt.Errorf("create credit lot ID: %w", err)
		}
		insertedLot, err := insertCreditGrantLot(tx, lotID, command.ID, now)
		if err != nil {
			return nil, "", fmt.Errorf("issue promotional credit lot: %w", err)
		}
		if insertedLot != lotID {
			return nil, "", application.ErrCreditCommandConflict
		}
		if err := insertCommandWalletEntry(tx, command, lotID, nil, "issue", command.AmountMicros, now); err != nil {
			return nil, "", err
		}
		available += command.AmountMicros
		return creditResult(accountVersion, available, 0, nil)
	case string(application.CreditDebit), string(application.CreditFreeze):
		lots, err := availableWalletLots(tx, command.ScopeID)
		if err != nil {
			return nil, "", fmt.Errorf("read eligible credit lots: %w", err)
		}
		eligible := int64(0)
		for _, lot := range lots {
			if lot.ModelKey != nil && (command.ModelKey == nil || *lot.ModelKey != *command.ModelKey) {
				continue
			}
			if eligible > math.MaxInt64-lot.AvailableMicros {
				return nil, "", application.ErrCreditCommandConflict
			}
			eligible += lot.AvailableMicros
		}
		if eligible < command.AmountMicros {
			return nil, "", domain.ErrWalletInsufficient
		}
		remaining := command.AmountMicros
		var holdID *uuid.UUID
		if command.Action == string(application.CreditFreeze) {
			hold := command.ID
			if err := exactlyOne(tx.Select("id", "scope_id", "source_id", "command_id", "amount_micros", "status", "created_at").
				Create(&creditHoldRecord{
					ID:           hold,
					ScopeID:      command.ScopeID,
					SourceID:     command.SourceID,
					CommandID:    command.ID,
					AmountMicros: command.AmountMicros,
					Status:       "held",
					CreatedAt:    now,
				})); err != nil {
				return nil, "", fmt.Errorf("create credit freeze: %w", err)
			}
			holdID = &hold
		}
		for index := range lots {
			lot := lots[index]
			if lot.ModelKey != nil && (command.ModelKey == nil || *lot.ModelKey != *command.ModelKey) {
				continue
			}
			amount := min(remaining, lot.AvailableMicros)
			if amount == 0 {
				continue
			}
			if err := setLotAvailableCAS(tx, lot, lot.AvailableMicros-amount); err != nil {
				return nil, "", err
			}
			kind := "redeem"
			if holdID != nil {
				kind = "hold"
				if err := exactlyOne(tx.Create(&creditHoldAllocationRecord{
					HoldID:       *holdID,
					ScopeID:      command.ScopeID,
					LotID:        lot.ID,
					Ordinal:      index + 1,
					AmountMicros: amount,
				})); err != nil {
					return nil, "", fmt.Errorf("allocate credit freeze: %w", err)
				}
			}
			if err := insertCommandWalletEntry(tx, command, lot.ID, holdID, kind, amount, now); err != nil {
				return nil, "", err
			}
			remaining -= amount
			if remaining == 0 {
				break
			}
		}
		if remaining != 0 {
			return nil, "", domain.ErrWalletInsufficient
		}
		available -= command.AmountMicros
		held := int64(0)
		if holdID != nil {
			held = command.AmountMicros
		}
		return creditResult(accountVersion, available, held, holdID)
	case string(application.CreditCommit), string(application.CreditRelease):
		var hold struct {
			ID           uuid.UUID
			ScopeID      uuid.UUID
			AmountMicros int64
			Status       string
		}
		row := tx.Table("billing.credit_hold").
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id, scope_id, amount_micros, status").
			Where("id = ?", command.ReferenceID).
			Scan(&hold)
		if row.Error != nil {
			return nil, "", fmt.Errorf("lock credit freeze: %w", row.Error)
		}
		if row.RowsAffected == 0 || hold.ScopeID != command.ScopeID || hold.Status != "held" {
			return nil, "", application.ErrCreditCommandConflict
		}
		if command.Action == string(application.CreditRelease) && command.AmountMicros != hold.AmountMicros || command.Action == string(application.CreditCommit) && command.AmountMicros > hold.AmountMicros {
			return nil, "", application.ErrCreditCommandConflict
		}
		var allocations []struct {
			LotID           uuid.UUID
			AmountMicros    int64
			AvailableMicros int64
			Version         int64
			ExpiresAt       *time.Time
			RootLotID       *uuid.UUID
			ModelKey        *string
		}
		if err := tx.Table("billing.credit_hold_allocation AS a").
			Select("a.lot_id, a.amount_micros, l.available_micros, l.version, l.expires_at, l.root_lot_id, l.model_key").
			Joins("JOIN billing.wallet_lot AS l ON l.id = a.lot_id").
			Where("a.hold_id = ? AND a.scope_id = ?", hold.ID, hold.ScopeID).
			Order("a.ordinal").
			Scan(&allocations).Error; err != nil {
			return nil, "", fmt.Errorf("read credit freeze allocations: %w", err)
		}
		remaining := int64(0)
		if command.Action == string(application.CreditCommit) {
			remaining = command.AmountMicros
		}
		for _, allocation := range allocations {
			used := int64(0)
			if command.Action == string(application.CreditCommit) {
				used = min(remaining, allocation.AmountMicros)
				remaining -= used
			}
			if used > 0 {
				if err := insertCommandWalletEntry(tx, command, allocation.LotID, &hold.ID, "redeem", used, now); err != nil {
					return nil, "", err
				}
			}
			refund := allocation.AmountMicros - used
			if refund == 0 {
				continue
			}
			if allocation.ExpiresAt == nil || allocation.ExpiresAt.After(now) {
				lot := walletLot{ID: allocation.LotID, AvailableMicros: allocation.AvailableMicros, Version: allocation.Version}
				if lot.AvailableMicros > math.MaxInt64-refund {
					return nil, "", application.ErrCreditCommandConflict
				}
				if err := setLotAvailableCAS(tx, lot, lot.AvailableMicros+refund); err != nil {
					return nil, "", err
				}
				if err := insertCommandWalletEntry(tx, command, allocation.LotID, &hold.ID, "release", refund, now); err != nil {
					return nil, "", err
				}
				available += refund
			} else {
				if err := insertCommandWalletEntry(tx, command, allocation.LotID, &hold.ID, "expire", refund, now); err != nil {
					return nil, "", err
				}
				restored, err := restoreExpiredCreditHold(tx, command, hold.ID, allocation.LotID, allocation.RootLotID, allocation.ModelKey, refund, now)
				if err != nil {
					return nil, "", err
				}
				if restored {
					available += refund
				}
			}
		}
		if remaining != 0 {
			return nil, "", application.ErrCreditCommandConflict
		}
		status := "committed"
		if command.Action == string(application.CreditRelease) {
			status = "released"
		}
		updated := tx.Model(&creditHoldRecord{}).
			Where("id = ? AND status = ?", hold.ID, "held").
			Updates(map[string]any{
				"status":    status,
				"closed_at": now,
			})
		if updated.Error != nil {
			return nil, "", fmt.Errorf("close credit freeze: %w", updated.Error)
		}
		if updated.RowsAffected != 1 {
			return nil, "", application.ErrCreditCommandConflict
		}
		return creditResult(accountVersion, available, 0, &hold.ID)
	default:
		return nil, "", application.ErrInvalidCreditCommand
	}
}

func insertCommandWalletEntry(tx *gorm.DB, command creditCommandRow, lotID uuid.UUID, holdID *uuid.UUID, kind string, amount int64, at time.Time) error {
	entryID, err := uuid.NewV7()
	if err != nil {
		return fmt.Errorf("create wallet entry ID: %w", err)
	}
	commandID := command.ID
	row := tx.Select("id", "scope_id", "lot_id", "command_id", "hold_id", "kind", "amount_micros", "created_at").
		Create(&walletEntryRecord{
			ID:           &entryID,
			ScopeID:      command.ScopeID,
			LotID:        lotID,
			CommandID:    &commandID,
			HoldID:       holdID,
			Kind:         kind,
			AmountMicros: amount,
			CreatedAt:    at,
		})
	if row.Error != nil {
		return fmt.Errorf("append credit %s ledger entry: %w", kind, row.Error)
	}
	if row.RowsAffected != 1 {
		return fmt.Errorf("append credit %s ledger entry: inserted %d rows", kind, row.RowsAffected)
	}
	return nil
}

func restoreExpiredCreditHold(tx *gorm.DB, command creditCommandRow, holdID, originalLotID uuid.UUID, rootLotID *uuid.UUID, modelKey *string, amount int64, at time.Time) (bool, error) {
	root := originalLotID
	if rootLotID != nil {
		root = *rootLotID
	}
	if err := tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "root_lot_id"}},
		DoNothing: true,
	}).Create(&walletExpiryGraceRecord{
		RootLotID: root,
		ExpiresAt: at.Add(7 * 24 * time.Hour),
	}).Error; err != nil {
		return false, fmt.Errorf("preserve expired credit freeze: %w", err)
	}
	var deadline time.Time
	if err := tx.Table("billing.wallet_expiry_grace").
		Select("expires_at").
		Where("root_lot_id = ?", root).
		Scan(&deadline).Error; err != nil {
		return false, fmt.Errorf("read expired credit grace: %w", err)
	}
	if !deadline.After(at) {
		return false, nil
	}
	lotID, err := uuid.NewV7()
	if err != nil {
		return false, fmt.Errorf("create expired credit return lot ID: %w", err)
	}
	returned, err := insertCreditReturnLot(tx, lotID, command.ScopeID, holdID, amount, deadline, root, modelKey, at)
	if err != nil {
		return false, fmt.Errorf("restore expired frozen credit: %w", err)
	}
	if returned == nil || *returned != lotID {
		return false, application.ErrCreditCommandConflict
	}
	if err := insertCommandWalletEntry(tx, command, lotID, &holdID, "restore", amount, at); err != nil {
		return false, err
	}
	return true, nil
}

func creditResult(version, available, held int64, holdID *uuid.UUID) ([]byte, string, error) {
	data, err := json.Marshal(struct {
		AccountVersion  int64      `json:"account_version"`
		AvailableMicros int64      `json:"available_micros"`
		HeldMicros      int64      `json:"held_micros"`
		HoldID          *uuid.UUID `json:"hold_id,omitempty"`
	}{version, available, held, holdID})
	if err != nil {
		return nil, "", fmt.Errorf("encode credit command result: %w", err)
	}
	return data, "succeeded", nil
}

func commandReceipt(row creditCommandRow) application.CreditCommandReceipt {
	return application.CreditCommandReceipt{ID: row.ID, ScopeID: row.ScopeID, Action: application.CreditAction(row.Action), Status: row.Status,
		SourceID: row.SourceID, ReferenceID: row.ReferenceID, AmountMicros: row.AmountMicros,
		Result: []byte(row.Result), CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt}
}

func exactlyOne(result *gorm.DB) error {
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("expected one row, wrote %d", result.RowsAffected)
	}
	return nil
}
