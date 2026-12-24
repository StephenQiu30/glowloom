package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type walletBalance struct{ Available, Held, Version int64 }

func lockWallet(tx *gorm.DB, scope uuid.UUID, account *walletBalance) error {
	return tx.Table("ai.account").
		Select("available, held, version").
		Where("scope_id = ?", scope).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Row().Scan(&account.Available, &account.Held, &account.Version)
}

func settleWallet(tx *gorm.DB, call domain.Call, model domain.Model, account walletBalance, record *domain.Record, extraAllowed bool) error {
	micros, err := model.Price.Cost(record.Receipt.Usage)
	if err != nil {
		return err
	}
	capture, err := domain.Capture(record.Held, record.Authorized, micros)
	if err != nil {
		return err
	}
	if model.Release != nil && capture.Charged == 0 {
		return domain.ErrUnknown
	}
	charge, extra, released := capture.Charged, capture.Extra, capture.Released
	if extra > 0 {
		if !extraAllowed {
			return domain.ErrBudget
		}
		if err := checkMemberSpend(tx, call.Scope, call.Actor, extra); err != nil {
			return err
		}
	}
	if extra > account.Available {
		return domain.ErrFunds
	}
	applied, err := budgetChange(tx, call, -record.Held, charge)
	if err != nil {
		return err
	}
	if account.Held < record.Held {
		return domain.ErrConflict
	}
	if extra > 0 {
		if err := moneyEntry(tx, call, "freeze/settlement/"+call.ID.String(), "freeze", -extra, extra, 0); err != nil {
			return err
		}
	}
	if err := tx.Table("ai.money_event").Create(map[string]any{
		"id":              uuid.New(),
		"scope_id":        call.Scope,
		"actor_id":        call.Actor,
		"request_id":      call.ID,
		"event_key":       "settle/" + call.ID.String(),
		"kind":            "settle",
		"available_delta": 0,
		"held_delta":      -charge,
		"spent_delta":     charge,
		"source_hash":     call.Hash,
		"charged_project": applied.Project,
		"charged_run":     applied.Run,
	}).Error; err != nil {
		return err
	}
	if released > 0 {
		if err := money(tx, call, "release", released, -released, 0); err != nil {
			return err
		}
	}
	r := tx.Table("ai.account").
		Where("scope_id = ? AND version = ?", call.Scope, account.Version).
		Updates(map[string]any{
			"available": account.Available - extra + released,
			"held":      account.Held - record.Held,
			"version":   gorm.Expr("version + 1"),
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Table("ai.hold").
		Where("request_id = ? AND NOT closed", call.ID).
		Updates(map[string]any{
			"charged":       charge,
			"extra_charged": extra,
			"released":      released,
			"sale_micros":   micros,
			"overage":       capture.Overage,
			"closed":        true,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	record.Charged, record.Released = charge, released
	record.ExtraCharged, record.SaleMicros, record.Overage = extra, &micros, capture.Overage
	return nil
}

// releaseHeld closes the original hold after affirmative terminal evidence.
func releaseHeld(tx *gorm.DB, call domain.Call, out *domain.Record) error {
	platform, err := validationExists(tx, call.ID)
	if err != nil {
		return err
	}
	if platform {
		if err := closeValidation(tx, call.ID, 0); err != nil {
			return err
		}
	} else if err := releaseWallet(tx, call, out); err != nil {
		return err
	}
	if err := tx.Table("ai.request").
		Where("id = ?", call.ID).
		Updates(map[string]any{
			"state":      "released",
			"updated_at": gorm.Expr("clock_timestamp()"),
		}).Error; err != nil {
		return err
	}
	out.State = "released"
	out.Released = out.Held
	return nil
}

func releaseWallet(tx *gorm.DB, call domain.Call, out *domain.Record) error {
	if _, err := budgetChange(tx, call, -out.Held, 0); err != nil {
		return err
	}
	if err := money(tx, call, "release", out.Held, -out.Held, 0); err != nil {
		return err
	}
	r := tx.Table("ai.account").
		Where("scope_id = ? AND held >= ?", call.Scope, out.Held).
		Updates(map[string]any{
			"available": gorm.Expr("available + ?", out.Held),
			"held":      gorm.Expr("held - ?", out.Held),
			"version":   gorm.Expr("version + 1"),
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Table("ai.hold").
		Where("request_id = ? AND NOT closed", call.ID).
		Updates(map[string]any{
			"released": gorm.Expr("amount"),
			"closed":   true,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}
