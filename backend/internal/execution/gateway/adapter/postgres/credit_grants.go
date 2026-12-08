package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const creditGrantSelect = `SELECT o.id,o.scope_id,o.source_key AS key,o.credits,o.reason,o.proposer_id,
 o.recipient_kind,o.recipient_label,o.created_at,outcome.actor_id AS decided_by,outcome.decided_at,outcome.event_id,
 COALESCE(outcome.state,'pending') AS state
 FROM ai.credit_grant_order o
 LEFT JOIN ai.credit_grant_outcome outcome ON outcome.order_id=o.id`

func listCreditGrants(tx *gorm.DB) ([]domain.CreditGrantOrder, error) {
	rows := make([]domain.CreditGrantOrder, 0)
	err := tx.Raw(creditGrantSelect + ` ORDER BY (outcome.order_id IS NULL) DESC,o.created_at DESC,o.id DESC LIMIT 100`).Scan(&rows).Error
	return rows, err
}

func readCreditGrant(tx *gorm.DB, clause string, key any) (domain.CreditGrantOrder, error) {
	var order domain.CreditGrantOrder
	result := tx.Raw(creditGrantSelect+clause, key).Scan(&order)
	if result.Error != nil {
		return order, result.Error
	}
	if result.RowsAffected != 1 {
		return order, domain.ErrInvalid
	}
	return order, nil
}

// CreditGrantTerms describes a proposed issue before an idempotency reference is assigned.
type CreditGrantTerms struct {
	ScopeID uuid.UUID `json:"scope_id" binding:"required"`
	Credits int64     `json:"credits" binding:"required"`
	Reason  string    `json:"reason" binding:"required"`
}

// CreditGrantPreview carries the prior matching receipt and the reference for one additional issue.
type CreditGrantPreview struct {
	Key      string                   `json:"key" binding:"required"`
	Previous *domain.CreditGrantOrder `json:"previous,omitempty"`
}

// PreviewCreditGrant recovers committed work and gives concurrent retries the same next reference.
func (s *Store) PreviewCreditGrant(ctx context.Context, terms CreditGrantTerms) (CreditGrantPreview, error) {
	var out CreditGrantPreview
	in, err := (domain.CreditGrantInput{ScopeID: terms.ScopeID, Credits: terms.Credits, Reason: terms.Reason, Key: "preview"}).Normalize()
	if err != nil {
		return out, err
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, in.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var prior domain.CreditGrantOrder
		r := tx.Raw(creditGrantSelect+` WHERE o.proposer_id=? AND o.scope_id=? AND o.credits=? AND o.reason=? AND outcome.state='issued'
       ORDER BY outcome.decided_at DESC,o.id DESC LIMIT 1`, s.actor.ID, in.ScopeID, in.Credits, in.Reason).Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 0 {
			out.Previous = &prior
		}
		identity, err := json.Marshal([]any{"credit-grant-v1", s.actor.ID, in.ScopeID, in.Credits, in.Reason, prior.ID})
		if err != nil {
			return err
		}
		out.Key = uuid.NewHash(sha256.New(), uuid.NameSpaceOID, identity, 8).String()
		return nil
	})
	return out, err
}

// SubmitCreditGrant records a grant and posts its wallet receipt in the same transaction.
func (s *Store) SubmitCreditGrant(ctx context.Context, in domain.CreditGrantInput) (domain.CreditGrantOrder, error) {
	var order domain.CreditGrantOrder
	in, err := in.Normalize()
	if err != nil {
		return order, err
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, in.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		// Serialize submissions even when the same key targets a different wallet.
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "credit-grant/"+in.Key).Error; err != nil {
			return err
		}
		var existing struct{ ID uuid.UUID }
		r := tx.Raw("SELECT id FROM ai.credit_grant_order WHERE source_key=?", in.Key).Scan(&existing)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 0 {
			order, err = readCreditGrant(tx, " WHERE o.id=?", existing.ID)
			if err != nil {
				return err
			}
			if order.CreditGrantInput != in || order.ProposerID != s.actor.ID {
				return domain.ErrConflict
			}
			return nil
		}
		kind, label, err := creditRecipient(tx, in.ScopeID)
		if err != nil {
			return err
		}
		id := uuid.New()
		if err := tx.Exec(`INSERT INTO ai.credit_grant_order(id,source_key,scope_id,proposer_id,credits,reason,recipient_kind,recipient_label)
		 VALUES(?,?,?,?,?,?,?,?)`, id, in.Key, in.ScopeID, s.actor.ID, in.Credits, in.Reason, kind, label).Error; err != nil {
			return err
		}
		order, err = s.issueGrant(tx, id)
		return err
	})
	return order, err
}

// IssuePendingGrant explicitly completes a pre-existing proposal. Migration never awards credits.
func (s *Store) IssuePendingGrant(ctx context.Context, id uuid.UUID) (domain.CreditGrantOrder, error) {
	var order domain.CreditGrantOrder
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var err error
		order, err = s.issueGrant(tx, id)
		return err
	})
	return order, err
}

func (s *Store) issueGrant(tx *gorm.DB, id uuid.UUID) (domain.CreditGrantOrder, error) {
	var order domain.CreditGrantOrder
	if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "credit-review/"+id.String()).Error; err != nil {
		return order, err
	}
	order, err := readCreditGrant(tx, " WHERE o.id=?", id)
	if err != nil || order.State == "issued" {
		return order, err
	}
	if order.State != "pending" {
		return order, domain.ErrConflict
	}
	if _, _, err = creditRecipient(tx, order.ScopeID); err != nil {
		return order, err
	}
	payload, err := json.Marshal(order.CreditGrantInput)
	if err != nil {
		return order, err
	}
	event, err := s.grantCredits(tx, order.ScopeID, id.String(), "credit-order/"+id.String(), domain.Digest(payload), order.Credits)
	if err != nil {
		return order, err
	}
	if err := tx.Exec("INSERT INTO ai.credit_grant_outcome(order_id,state,actor_id,event_id) VALUES(?,'issued',?,?)", id, s.actor.ID, event).Error; err != nil {
		return order, err
	}
	return readCreditGrant(tx, " WHERE o.id=?", id)
}

// WithdrawCreditGrant closes an unissued proposal without creating a wallet transaction.
func (s *Store) WithdrawCreditGrant(ctx context.Context, id uuid.UUID) (domain.CreditGrantOrder, error) {
	var out domain.CreditGrantOrder
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "credit-review/"+id.String()).Error; err != nil {
			return err
		}
		order, err := readCreditGrant(tx, " WHERE o.id=?", id)
		if err != nil {
			return err
		}
		if order.ProposerID != s.actor.ID {
			return domain.ErrForbidden
		}
		switch order.State {
		case "pending":
			if err := tx.Exec("INSERT INTO ai.credit_grant_outcome(order_id,state,actor_id) VALUES(?,'withdrawn',?)", id, s.actor.ID).Error; err != nil {
				return err
			}
			order, err = readCreditGrant(tx, " WHERE o.id=?", id)
			if err != nil {
				return err
			}
		case "withdrawn":
		default:
			return domain.ErrConflict
		}
		out = order
		return nil
	})
	return out, err
}

func creditRecipient(tx *gorm.DB, scope uuid.UUID) (string, string, error) {
	var recipient struct {
		Kind  string
		Owner *uuid.UUID
		Team  *uuid.UUID
	}
	row := tx.Raw("SELECT kind,owner_user_id AS owner,team_id AS team FROM workspace.creation_scope WHERE id=? FOR SHARE", scope).Scan(&recipient)
	if row.Error != nil {
		return "", "", row.Error
	}
	if row.RowsAffected != 1 {
		return "", "", domain.ErrInvalid
	}
	var named struct{ Label string }
	if recipient.Kind == "personal" {
		row = tx.Raw(`SELECT display_name AS label FROM identity."user"
		 WHERE id=? AND status='active' AND NOT is_delete FOR SHARE`, recipient.Owner).Scan(&named)
	} else {
		row = tx.Raw(`SELECT name AS label FROM workspace.team
		 WHERE id=? AND status='active' AND NOT governance_blocked FOR SHARE`, recipient.Team).Scan(&named)
	}
	if row.Error != nil {
		return "", "", row.Error
	}
	if row.RowsAffected != 1 {
		return "", "", domain.ErrInvalid
	}
	return recipient.Kind, named.Label, nil
}

// CreditRecipient identifies an eligible wallet in the grant picker.
type CreditRecipient struct {
	ScopeID uuid.UUID `json:"scope_id" binding:"required"`
	Kind    string    `json:"kind" binding:"required"`
	Label   string    `json:"label" binding:"required"`
	Login   string    `json:"login,omitempty"`
}

// CreditRecipients searches eligible grant wallets for a platform administrator.
func (s *Store) CreditRecipients(ctx context.Context, search, kind string) ([]CreditRecipient, error) {
	search = strings.TrimSpace(search)
	if utf8.RuneCountInString(search) > 100 || (kind != "" && kind != "personal" && kind != "team") {
		return nil, domain.ErrInvalid
	}
	rows := make([]CreditRecipient, 0)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		return tx.Raw(`SELECT s.id AS scope_id,s.kind,COALESCE(u.display_name,t.name) AS label,COALESCE(u.login_name,'') AS login
		 FROM workspace.creation_scope s
		 LEFT JOIN identity."user" u ON u.id=s.owner_user_id AND u.status='active' AND NOT u.is_delete
		 LEFT JOIN workspace.team t ON t.id=s.team_id AND t.status='active' AND NOT t.governance_blocked
		 WHERE (u.id IS NOT NULL OR t.id IS NOT NULL) AND (?='' OR s.kind=?)
           AND strpos(lower(concat_ws(' ',u.display_name,u.login_name,t.name,s.id::text)),lower(?))>0
		 ORDER BY (s.owner_user_id IS NOT DISTINCT FROM ?::uuid) DESC,label,s.id LIMIT 30`, kind, kind, search, s.actor.ID).Scan(&rows).Error
	})
	return rows, err
}

// CreditOrderCount counts orders in one lifecycle state before pagination.
type CreditOrderCount struct {
	State string `json:"state" binding:"required"`
	Count int64  `json:"count" binding:"required"`
}

// CreditOrderPage is filtered before pagination, including historical orders.
type CreditOrderPage struct {
	Items  []domain.CreditGrantOrder `json:"items" binding:"required"`
	Total  int64                     `json:"total" binding:"required"`
	States []CreditOrderCount        `json:"states" binding:"required"`
}

// CreditOrders searches all orders after verifying the platform operator.
func (s *Store) CreditOrders(ctx context.Context, state, search string, page, limit int) (CreditOrderPage, error) {
	out := CreditOrderPage{Items: []domain.CreditGrantOrder{}, States: []CreditOrderCount{}}
	switch state {
	case "", "pending", "issued", "withdrawn", "rejected":
	default:
		return out, domain.ErrInvalid
	}
	search = strings.TrimSpace(search)
	if page < 1 || page > 1000000 || limit < 1 || limit > 100 || utf8.RuneCountInString(search) > 120 {
		return out, domain.ErrInvalid
	}
	err := platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		out = CreditOrderPage{Items: []domain.CreditGrantOrder{}, States: []CreditOrderCount{}}
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		q := " FROM (" + creditGrantSelect + ") orders WHERE true"
		var args []any
		if search != "" {
			q += " AND strpos(lower(concat_ws(' ',id,scope_id,recipient_label,key,event_id)),lower(?))>0"
			args = append(args, search)
		}
		if err := tx.Raw("SELECT state,count(*) AS count"+q+" GROUP BY state ORDER BY state", args...).Scan(&out.States).Error; err != nil {
			return err
		}
		for _, group := range out.States {
			if state == "" || group.State == state {
				out.Total += group.Count
			}
		}
		if state != "" {
			q += " AND state=?"
			args = append(args, state)
		}
		return tx.Raw("SELECT *"+q+" ORDER BY (state='pending') DESC,created_at DESC,id DESC LIMIT ? OFFSET ?", append(args, limit, (page-1)*limit)...).Scan(&out.Items).Error
	})
	return out, err
}
