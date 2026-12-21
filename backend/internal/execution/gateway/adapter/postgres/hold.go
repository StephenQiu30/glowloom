package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type walletBalance struct{ Available, Held, Version int64 }

func lockWallet(tx *gorm.DB, scope uuid.UUID, account *walletBalance) error {
	return tx.Raw("SELECT available,held,version FROM ai.account WHERE scope_id=? FOR UPDATE", scope).Row().Scan(&account.Available, &account.Held, &account.Version)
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
	if err := tx.Exec(`INSERT INTO ai.money_event
		(id,scope_id,actor_id,request_id,event_key,kind,available_delta,held_delta,spent_delta,source_hash,charged_project,charged_run)
		VALUES(?,?,?,?,?,'settle',0,?,?,?,?,?)`, uuid.New(), call.Scope, call.Actor, call.ID, "settle/"+call.ID.String(), -charge, charge, call.Hash, applied.Project, applied.Run).Error; err != nil {
		return err
	}
	if released > 0 {
		if err := money(tx, call, "release", released, -released, 0); err != nil {
			return err
		}
	}
	r := tx.Exec("UPDATE ai.account SET available=?,held=?,version=version+1 WHERE scope_id=? AND version=?", account.Available-extra+released, account.Held-record.Held, call.Scope, account.Version)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Exec("UPDATE ai.hold SET charged=?,extra_charged=?,released=?,sale_micros=?,overage=?,closed=true WHERE request_id=? AND NOT closed", charge, extra, released, micros, capture.Overage, call.ID)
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
	if err := tx.Exec("UPDATE ai.request SET state='released',updated_at=clock_timestamp() WHERE id=?", call.ID).Error; err != nil {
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
	r := tx.Exec("UPDATE ai.account SET available=available+?,held=held-?,version=version+1 WHERE scope_id=? AND held>=?", out.Held, out.Held, call.Scope, out.Held)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	r = tx.Exec("UPDATE ai.hold SET released=amount,closed=true WHERE request_id=? AND NOT closed", call.ID)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}
