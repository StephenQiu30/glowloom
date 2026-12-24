package postgres

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// CreditFlowDay reports effective spend by original settlement date. A release returns unused held credits.
type CreditFlowDay struct {
	Day         string `json:"day" binding:"required"`
	Purchased   string `json:"purchased" binding:"required"`
	Promotional string `json:"promotional" binding:"required"`
	Other       string `json:"other" binding:"required"`
	Frozen      string `json:"frozen" binding:"required"`
	Spent       string `json:"spent" binding:"required"`
	Released    string `json:"released" binding:"required"`
}

// CreditFlowReport separates gateway stock and flows from paid entitlement credits.
type CreditFlowReport struct {
	Finance         bool            `json:"finance" binding:"required"`
	AsOf            time.Time       `json:"as_of" binding:"required"`
	Available       string          `json:"available" binding:"required"`
	Held            string          `json:"held" binding:"required"`
	Purchased       string          `json:"purchased" binding:"required"`
	PurchaseEntries int64           `json:"purchase_entries" binding:"required"`
	Days            []CreditFlowDay `json:"days" binding:"required" gorm:"-"`
}

// CreditMovement links one posted change to its original order, lot or request.
type CreditMovement struct {
	ID        uuid.UUID  `json:"id" binding:"required"`
	ScopeID   uuid.UUID  `json:"scope_id" binding:"required"`
	Recipient string     `json:"recipient" binding:"required"`
	Kind      string     `json:"kind" binding:"required"`
	Amount    string     `json:"amount" binding:"required"`
	CreatedAt time.Time  `json:"created_at" binding:"required"`
	RequestID *uuid.UUID `json:"request_id,omitempty"`
	OrderID   *uuid.UUID `json:"order_id,omitempty"`
	LotID     *uuid.UUID `json:"lot_id,omitempty"`
}

// MovementFilter selects a time window and a cursor within its ordered ledger.
type MovementFilter struct {
	Days, Limit  int
	AsOf         time.Time
	Scope        *uuid.UUID
	Kind, Cursor string
}

// CreditMovementPage contains a stable slice of matching ledger entries.
type CreditMovementPage struct {
	Items []CreditMovement `json:"items" binding:"required"`
	Next  string           `json:"next,omitempty"`
}

// flowStart aligns a supplied report cutoff with the first Shanghai calendar day.
const flowStart = `(date_trunc('day',coalesce(?::timestamptz,transaction_timestamp()),'Asia/Shanghai') - (?::int - 1) * interval '24 hours')`

func validFlowDays(days int) bool { return days == 7 || days == 30 || days == 90 }

// AuthorizeAdmin verifies the operator holds an active platform-admin session.
func (s *Store) AuthorizeAdmin(ctx context.Context) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true)
	})
}

// creditFinanceAccess verifies the operator and applies the same scope grants as the data center.
func (s *Store) creditFinanceAccess(ctx context.Context, tx *gorm.DB, scope *uuid.UUID) (bool, error) {
	if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
		return false, err
	}
	var count int64
	err := tx.Table("data_center.permissions(?)", s.actor.ID).
		Where("finance AND organization_id IS NULL AND project_id IS NULL AND (scope_id IS NULL OR scope_id = ?)", scope).
		Limit(1).
		Count(&count).Error
	return count > 0, err
}

// CreditFlow reads platform balances and gross movements in one snapshot.
func (s *Store) CreditFlow(ctx context.Context, days int, scope *uuid.UUID) (CreditFlowReport, error) {
	var out CreditFlowReport
	if !validFlowDays(days) {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		finance, err := s.creditFinanceAccess(ctx, tx, scope)
		if err != nil {
			return err
		}
		out.Finance = finance
		if !finance {
			if err := tx.Table("(SELECT 1) AS _").Select("transaction_timestamp()").Row().Scan(&out.AsOf); err != nil {
				return err
			}
			grantsSub := tx.Table("ai.credit_grant_order AS o").
				Select("(g.decided_at AT TIME ZONE 'Asia/Shanghai')::date AS day, sum(o.credits) AS promotional").
				Joins("JOIN ai.credit_grant_outcome g ON g.order_id = o.id").
				Where("g.state = ? AND (?::uuid IS NULL OR o.scope_id = ?) AND g.decided_at BETWEEN "+flowStart+" AND transaction_timestamp()",
					"issued", scope, scope, out.AsOf, days).
				Group("day")
			return tx.Table("(SELECT (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - i AS day FROM generate_series(0, ? - 1) i) AS d", days).
				Select("to_char(d.day, 'YYYY-MM-DD') AS day, coalesce(grants.promotional, 0)::text AS promotional").
				Joins("LEFT JOIN (?) AS grants ON grants.day = d.day", grantsSub).
				Order("d.day").
				Scan(&out.Days).Error
		}
		if err := tx.Table("ai.account").
			Select("transaction_timestamp() AS as_of, coalesce(sum(available), 0)::text AS available, coalesce(sum(held), 0)::text AS held").
			Where("?::uuid IS NULL OR scope_id = ?", scope, scope).
			Row().Scan(&out.AsOf, &out.Available, &out.Held); err != nil {
			return err
		}
		// Paid lot issuance is measured in entitlement credits independently of the gateway balance.
		paidSub := tx.Table("billing.wallet_entry AS e").
			Select("(e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day, trim_scale(sum(e.amount_micros) / ?::numeric) AS purchased", billing.MicrosPerCredit).
			Joins("JOIN billing.wallet_lot l ON l.id = e.lot_id").
			Where("e.kind = ? AND l.source_kind = ? AND (?::uuid IS NULL OR e.scope_id = ?) AND e.created_at BETWEEN "+flowStart+" AND transaction_timestamp()",
				"issue", "paid", scope, scope, out.AsOf, days).
			Group("day")
		dailySub := tx.Table("ai.credit_activity AS e").
			Select(`(e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
				sum(e.available_delta) FILTER(WHERE e.kind='grant' AND g.event_id IS NOT NULL) AS promotional,
				sum(e.available_delta) FILTER(WHERE e.kind='grant' AND g.event_id IS NULL) AS other,
				sum(e.held_delta) FILTER(WHERE e.kind='freeze') AS frozen,
				sum(e.spent_delta) FILTER(WHERE e.kind='settle') AS spent,
				sum(e.available_delta) FILTER(WHERE e.kind='release') AS released`).
			Joins("LEFT JOIN ai.credit_grant_outcome g ON g.event_id = e.id").
			Where("e.created_at BETWEEN "+flowStart+" AND transaction_timestamp() AND (?::uuid IS NULL OR e.scope_id = ?)",
				out.AsOf, days, scope, scope).
			Group("day")
		if err := tx.Table("(SELECT (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date - i AS day FROM generate_series(0, ? - 1) i) AS d", days).
			Select(`to_char(d.day, 'YYYY-MM-DD') AS day, coalesce(daily.promotional, 0)::text AS promotional,
				coalesce(daily.other, 0)::text AS other, coalesce(daily.frozen, 0)::text AS frozen,
				coalesce(daily.spent, 0)::text AS spent, coalesce(daily.released, 0)::text AS released,
				coalesce(paid.purchased, 0)::text AS purchased`).
			Joins("LEFT JOIN (?) AS daily ON daily.day = d.day", dailySub).
			Joins("LEFT JOIN (?) AS paid ON paid.day = d.day", paidSub).
			Order("d.day").
			Scan(&out.Days).Error; err != nil {
			return err
		}
		return tx.Table("billing.wallet_entry AS e").
			Select("trim_scale(coalesce(sum(e.amount_micros), 0) / ?::numeric)::text, count(*)", billing.MicrosPerCredit).
			Joins("JOIN billing.wallet_lot l ON l.id = e.lot_id").
			Where("e.kind = ? AND l.source_kind = ? AND (?::uuid IS NULL OR e.scope_id = ?) AND e.created_at BETWEEN "+flowStart+" AND transaction_timestamp()",
				"issue", "paid", scope, scope, out.AsOf, days).
			Row().Scan(&out.Purchased, &out.PurchaseEntries)
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	return out, err
}

// CreditMovements returns ledger entries visible under data-center finance grants.
func (s *Store) CreditMovements(ctx context.Context, f MovementFilter) (CreditMovementPage, error) {
	return s.creditMovements(ctx, f, false)
}

// CreditAccountMovements returns the ledger for a single personal account to a platform administrator.
func (s *Store) CreditAccountMovements(ctx context.Context, f MovementFilter) (CreditMovementPage, error) {
	if f.Scope == nil || *f.Scope == uuid.Nil {
		return CreditMovementPage{}, domain.ErrInvalid
	}
	return s.creditMovements(ctx, f, true)
}

func (s *Store) creditMovements(ctx context.Context, f MovementFilter, personalAccount bool) (CreditMovementPage, error) {
	out := CreditMovementPage{Items: []CreditMovement{}}
	switch f.Kind {
	case "", "promotional", "other", "freeze", "settle", "release", "purchase", "correction":
	default:
		return out, domain.ErrInvalid
	}
	if !validFlowDays(f.Days) || f.Limit < 1 || f.Limit > 100 {
		return out, domain.ErrInvalid
	}
	var cutoff time.Time
	var id uuid.UUID
	var purchase bool
	if f.Cursor != "" {
		parts := strings.Split(f.Cursor, "|")
		if len(parts) != 3 || (parts[1] != "g" && parts[1] != "p") {
			return out, domain.ErrInvalid
		}
		var err error
		if cutoff, err = time.Parse(time.RFC3339Nano, parts[0]); err != nil {
			return out, domain.ErrInvalid
		}
		if id, err = uuid.Parse(parts[2]); err != nil {
			return out, domain.ErrInvalid
		}
		purchase = parts[1] == "p"
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if personalAccount {
			if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
				return err
			}
		} else {
			finance, err := s.creditFinanceAccess(ctx, tx, f.Scope)
			if err != nil {
				return err
			}
			if !finance {
				return domain.ErrForbidden
			}
		}
		moneyEvents := tx.Table("ai.money_event AS e").
			Select(`e.id, e.scope_id, e.created_at, e.request_id, g.order_id, NULL::uuid AS lot_id,
				CASE WHEN e.kind = 'grant' THEN CASE WHEN g.event_id IS NULL THEN 'other' ELSE 'promotional' END ELSE e.kind END AS kind,
				(CASE e.kind WHEN 'freeze' THEN e.held_delta WHEN 'settle' THEN e.spent_delta ELSE e.available_delta END)::text AS amount`).
			Joins("LEFT JOIN ai.credit_grant_outcome g ON g.event_id = e.id")
		paidEntries := tx.Table("billing.wallet_entry AS e").
			Select("e.id, e.scope_id, e.created_at, NULL::uuid AS request_id, NULL::uuid AS order_id, e.lot_id, 'purchase' AS kind, trim_scale(e.amount_micros::numeric / ?::numeric)::text AS amount", billing.MicrosPerCredit).
			Joins("JOIN billing.wallet_lot l ON l.id = e.lot_id").
			Where("e.kind = ? AND l.source_kind = ?", "issue", "paid")
		var asOf *time.Time
		if !f.AsOf.IsZero() {
			asOf = &f.AsOf
		}
		q := tx.Table("((?) UNION ALL (?)) AS m", moneyEvents, paidEntries).
			Select("m.*, coalesce(nullif(u.display_name, ''), nullif(t.name, ''), m.scope_id::text) AS recipient").
			Joins("JOIN workspace.creation_scope s ON s.id = m.scope_id").
			Joins(`LEFT JOIN identity."user" u ON u.id = s.owner_user_id`).
			Joins("LEFT JOIN workspace.team t ON t.id = s.team_id").
			Where("m.created_at BETWEEN "+flowStart+" AND coalesce(?::timestamptz, transaction_timestamp()) AND m.created_at <= transaction_timestamp()", asOf, f.Days, asOf)
		if f.Scope != nil {
			q = q.Where("m.scope_id = ?", *f.Scope)
		}
		if personalAccount {
			q = q.Where("s.kind = ?", "personal")
		}
		if f.Kind != "" {
			q = q.Where("m.kind = ?", f.Kind)
		}
		if f.Cursor != "" {
			q = q.Where("(m.created_at, (m.lot_id IS NOT NULL), m.id) < (?, ?, ?)", cutoff, purchase, id)
		}
		if err := q.Order("m.created_at DESC, (m.lot_id IS NOT NULL) DESC, m.id DESC").Limit(f.Limit + 1).Scan(&out.Items).Error; err != nil {
			return err
		}
		if len(out.Items) > f.Limit {
			out.Items = out.Items[:f.Limit]
			last := out.Items[f.Limit-1]
			source := "g"
			if last.LotID != nil {
				source = "p"
			}
			out.Next = last.CreatedAt.UTC().Format(time.RFC3339Nano) + "|" + source + "|" + last.ID.String()
		}
		return nil
	})
	return out, err
}
