package postgres

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// CreditAccount records the owner's personal balance and actual usage.
type CreditAccount struct {
	UserID    uuid.UUID  `json:"user_id" binding:"required"`
	ScopeID   *uuid.UUID `json:"scope_id,omitempty"`
	Label     string     `json:"label" binding:"required"`
	Login     string     `json:"login" binding:"required"`
	Status    string     `json:"status" binding:"required"`
	Deleted   bool       `json:"deleted" binding:"required"`
	Available string     `json:"available" binding:"required"`
	Held      string     `json:"held" binding:"required"`
	Spent     string     `json:"spent" binding:"required"`
}

// CreditAccountPage combines a page of authorized users with its ledger cutoff.
type CreditAccountPage struct {
	Items        []CreditAccount `json:"items" binding:"required"`
	Total        int64           `json:"total" binding:"required"`
	AsOf         time.Time       `json:"as_of" binding:"required"`
	PlatformWide bool            `json:"platform_wide" binding:"required"`
}

// CreditAccountFilter selects the user search, usage window, and page.
type CreditAccountFilter struct {
	Search            string
	Days, Page, Limit int
}

// CreditAccounts lists all users' personal accounts for platform administrators.
// Pagination runs before aggregating usage so only the displayed users' ledgers are read.
func (s *Store) CreditAccounts(ctx context.Context, filter CreditAccountFilter) (CreditAccountPage, error) {
	out := CreditAccountPage{Items: []CreditAccount{}}
	search := strings.TrimSpace(filter.Search)
	if !validFlowDays(filter.Days) || filter.Page < 1 || filter.Page > 1000000 ||
		filter.Limit < 1 || filter.Limit > 100 || utf8.RuneCountInString(search) > 100 {
		return out, domain.ErrInvalid
	}
	err := platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		out = CreditAccountPage{Items: []CreditAccount{}}
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := tx.Table("(SELECT 1) AS _").Select("transaction_timestamp()").Row().Scan(&out.AsOf); err != nil {
			return err
		}
		out.PlatformWide = true
		baseUsers := func() *gorm.DB {
			return tx.Table(`identity."user" AS u`).
				Joins("LEFT JOIN workspace.creation_scope s ON s.owner_user_id = u.id AND s.kind = 'personal'").
				Where("strpos(lower(concat_ws(' ', u.id, u.display_name, u.login_name)), lower(?)) > 0", search)
		}
		if err := baseUsers().Count(&out.Total).Error; err != nil {
			return err
		}
		pageSub := baseUsers().
			Select("u.id AS user_id, s.id AS scope_id, u.display_name AS label, u.login_name AS login, u.status, u.is_delete AS deleted, u.create_time").
			Order("u.create_time DESC, u.id DESC").
			Limit(filter.Limit).
			Offset((filter.Page - 1) * filter.Limit)
		return tx.Table("(?) AS p", pageSub).
			Select(`p.user_id, p.scope_id, p.label, p.login, p.status, p.deleted,
				coalesce(a.available, 0)::text AS available, coalesce(a.held, 0)::text AS held,
				coalesce(usage.spent, 0)::text AS spent`).
			Joins("LEFT JOIN ai.account a ON a.scope_id = p.scope_id").
			Joins(`LEFT JOIN LATERAL (
				SELECT sum(e.spent_delta) AS spent FROM ai.credit_activity e
				WHERE e.scope_id = p.scope_id AND e.kind = 'settle'
					AND e.created_at BETWEEN `+flowStart+` AND transaction_timestamp()
			) usage ON true`, out.AsOf, filter.Days).
			Order("p.create_time DESC, p.user_id DESC").
			Scan(&out.Items).Error
	})
	return out, err
}
