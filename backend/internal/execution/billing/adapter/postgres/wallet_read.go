package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
)

// ReadWallet runs on a connection whose caller has already locked the current
// session and creation-scope membership. The cursor is local to that scope.
func (s *Store) ReadWallet(ctx context.Context, scope uuid.UUID, history bool, cursor *uuid.UUID) (application.WalletView, error) {
	view, _, err := s.ReadWalletWithBalance(ctx, scope, history, cursor, nil)
	return view, err
}

// ReadWalletWithBalance uses a versioned cache candidate for balances while
// keeping every history page in PostgreSQL.
func (s *Store) ReadWalletWithBalance(ctx context.Context, scope uuid.UUID, history bool, cursor *uuid.UUID, cached *application.WalletBalance) (application.WalletView, application.WalletBalance, error) {
	view := application.WalletView{HistoryAvailable: history, Entries: []application.WalletEntry{}}
	tx := s.db.WithContext(ctx)
	var balance application.WalletBalance
	if cached != nil {
		balance = *cached
	} else {
		newDB := func() *gorm.DB { return tx.Session(&gorm.Session{NewDB: true}) }
		existsSub := newDB().Table("billing.wallet_account").Select("1").Where("scope_id = ?", scope)
		versionSub := newDB().Table("billing.wallet_account").Select("version").Where("scope_id = ?", scope)
		generalSub := newDB().Table("billing.wallet_lot").
			Select("trim_scale(COALESCE(sum(available_micros),0)*0.00001)::text").
			Where("scope_id = ? AND model_key IS NULL AND (expires_at IS NULL OR expires_at > transaction_timestamp())", scope)
		restrictedSub := newDB().Table("billing.wallet_lot").
			Select("trim_scale(COALESCE(sum(available_micros),0)*0.00001)::text").
			Where("scope_id = ? AND model_key IS NOT NULL AND (expires_at IS NULL OR expires_at > transaction_timestamp())", scope)
		walletHeldSub := newDB().Table("billing.wallet_hold AS h").
			Select("sum(r.amount_micros)").
			Joins("JOIN billing.reservation AS r ON r.id = h.reservation_id AND r.status = ? AND NOT r.is_delete", "held").
			Where("h.scope_id = ?", scope)
		creditHeldSub := newDB().Table("billing.credit_hold").
			Select("sum(amount_micros)").
			Where("scope_id = ? AND status = ?", scope, "held")
		redeemedTodaySub := newDB().Table("billing.wallet_entry").
			Select("trim_scale(COALESCE(sum(amount_micros),0)*0.00001)::text").
			Where("scope_id = ? AND kind = ? AND created_at >= date_trunc('day',transaction_timestamp(),'Asia/Shanghai')", scope, "redeem")
		err := tx.Table("(SELECT 1) AS _").
			Select("EXISTS (?) AS enabled, COALESCE((?), 0) AS version, (?) AS general_credits, (?) AS restricted_credits, trim_scale((COALESCE((?), 0) + COALESCE((?), 0))*0.00001)::text AS held_credits, (?) AS redeemed_today",
				existsSub, versionSub, generalSub, restrictedSub, walletHeldSub, creditHeldSub, redeemedTodaySub).
			Scan(&balance).Error
		if err != nil {
			return view, application.WalletBalance{}, err
		}
	}
	view.Enabled = balance.Enabled
	view.Version = balance.Version
	view.GeneralCredits, view.RestrictedCredits = balance.GeneralCredits, balance.RestrictedCredits
	view.HeldCredits, view.RedeemedToday = balance.HeldCredits, balance.RedeemedToday
	if !view.Enabled || !history {
		return view, balance, nil
	}
	const pageSize = 20
	query := tx.Table("billing.wallet_entry AS e").
		Select("e.id, e.kind, trim_scale(e.amount_micros::numeric*0.00001)::text AS credits, l.source_kind AS source, coalesce(attribution.model_key, l.model_key) AS model_key, l.expires_at, e.created_at, r.operation_id").
		Joins("JOIN billing.wallet_lot AS l ON l.id = e.lot_id").
		Joins("LEFT JOIN billing.reservation AS r ON r.id = e.reservation_id").
		Joins("LEFT JOIN LATERAL (SELECT model_key FROM billing.ledger_entry WHERE operation_id = r.operation_id AND project_id = r.project_id AND entry_type = 'reserve' AND NOT is_delete ORDER BY id LIMIT 1) AS attribution ON true").
		Where("e.scope_id = ?", scope)
	if cursor != nil {
		cursorSub := tx.Session(&gorm.Session{NewDB: true}).
			Table("billing.wallet_entry").
			Select("created_at, id").
			Where("id = ? AND scope_id = ?", *cursor, scope)
		query = query.Where("(e.created_at, e.id) < (?)", cursorSub)
	}
	rows, err := query.Order("e.created_at DESC, e.id DESC").Limit(pageSize + 1).Rows()
	if err != nil {
		return view, balance, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var entry application.WalletEntry
		if err := rows.Scan(&entry.ID, &entry.Kind, &entry.Credits, &entry.Source, &entry.ModelKey,
			&entry.ExpiresAt, &entry.CreatedAt, &entry.OperationID); err != nil {
			return view, balance, err
		}
		view.Entries = append(view.Entries, entry)
	}
	if err := rows.Err(); err != nil {
		return view, balance, err
	}
	if len(view.Entries) > pageSize {
		view.Entries = view.Entries[:pageSize]
		next := view.Entries[pageSize-1].ID
		view.NextCursor = &next
	}
	return view, balance, nil
}
