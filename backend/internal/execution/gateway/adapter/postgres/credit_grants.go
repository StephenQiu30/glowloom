package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func creditGrantQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("ai.credit_grant_order AS o").
		Select(`o.id, o.scope_id, o.source_key AS key, o.credits, o.reason, o.proposer_id,
			o.recipient_kind, o.recipient_label, o.created_at, outcome.actor_id AS decided_by,
			outcome.decided_at, outcome.event_id, COALESCE(outcome.state, 'pending') AS state`).
		Joins("LEFT JOIN ai.credit_grant_outcome outcome ON outcome.order_id = o.id")
}

func listCreditGrants(tx *gorm.DB) ([]domain.CreditGrantOrder, error) {
	rows := make([]domain.CreditGrantOrder, 0)
	err := creditGrantQuery(tx).
		Order("(outcome.order_id IS NULL) DESC, o.created_at DESC, o.id DESC").
		Limit(100).
		Scan(&rows).Error
	return rows, err
}

func readCreditGrantByID(tx *gorm.DB, id uuid.UUID) (domain.CreditGrantOrder, error) {
	var order domain.CreditGrantOrder
	result := creditGrantQuery(tx).Where("o.id = ?", id).Scan(&order)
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
		r := creditGrantQuery(tx).
			Where("o.proposer_id = ? AND o.scope_id = ? AND o.credits = ? AND o.reason = ? AND outcome.state = ?",
				s.actor.ID, in.ScopeID, in.Credits, in.Reason, "issued").
			Order("outcome.decided_at DESC, o.id DESC").
			Limit(1).
			Scan(&prior)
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
		if err := advisoryLock(tx, "credit-grant/"+in.Key); err != nil {
			return err
		}
		var existing struct{ ID uuid.UUID }
		r := tx.Table("ai.credit_grant_order").
			Select("id").
			Where("source_key = ?", in.Key).
			Scan(&existing)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 0 {
			order, err = readCreditGrantByID(tx, existing.ID)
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
		if err := tx.Table("ai.credit_grant_order").Create(map[string]any{
			"id":              id,
			"source_key":      in.Key,
			"scope_id":        in.ScopeID,
			"proposer_id":     s.actor.ID,
			"credits":         in.Credits,
			"reason":          in.Reason,
			"recipient_kind":  kind,
			"recipient_label": label,
		}).Error; err != nil {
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
	if err := advisoryLock(tx, "credit-review/"+id.String()); err != nil {
		return order, err
	}
	order, err := readCreditGrantByID(tx, id)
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
	if err := tx.Table("ai.credit_grant_outcome").Create(map[string]any{
		"order_id": id,
		"state":    "issued",
		"actor_id": s.actor.ID,
		"event_id": event,
	}).Error; err != nil {
		return order, err
	}
	return readCreditGrantByID(tx, id)
}

// WithdrawCreditGrant closes an unissued proposal without creating a wallet transaction.
func (s *Store) WithdrawCreditGrant(ctx context.Context, id uuid.UUID) (domain.CreditGrantOrder, error) {
	var out domain.CreditGrantOrder
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := advisoryLock(tx, "credit-review/"+id.String()); err != nil {
			return err
		}
		order, err := readCreditGrantByID(tx, id)
		if err != nil {
			return err
		}
		if order.ProposerID != s.actor.ID {
			return domain.ErrForbidden
		}
		switch order.State {
		case "pending":
			if err := tx.Table("ai.credit_grant_outcome").Create(map[string]any{
				"order_id": id,
				"state":    "withdrawn",
				"actor_id": s.actor.ID,
			}).Error; err != nil {
				return err
			}
			order, err = readCreditGrantByID(tx, id)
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
	row := tx.Table("workspace.creation_scope").
		Select("kind, owner_user_id AS owner, team_id AS team").
		Where("id = ?", scope).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&recipient)
	if row.Error != nil {
		return "", "", row.Error
	}
	if row.RowsAffected != 1 {
		return "", "", domain.ErrInvalid
	}
	var named struct{ Label string }
	if recipient.Kind == "personal" {
		row = tx.Table(`identity."user"`).
			Select("display_name AS label").
			Where("id = ? AND status = ? AND NOT is_delete", recipient.Owner, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&named)
	} else {
		row = tx.Table("workspace.team").
			Select("name AS label").
			Where("id = ? AND status = ? AND NOT governance_blocked", recipient.Team, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&named)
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
		return tx.Table("workspace.creation_scope AS s").
			Select("s.id AS scope_id, s.kind, COALESCE(u.display_name, t.name) AS label, COALESCE(u.login_name, '') AS login").
			Joins(`LEFT JOIN identity."user" u ON u.id = s.owner_user_id AND u.status = 'active' AND NOT u.is_delete`).
			Joins("LEFT JOIN workspace.team t ON t.id = s.team_id AND t.status = 'active' AND NOT t.governance_blocked").
			Where("(u.id IS NOT NULL OR t.id IS NOT NULL) AND (? = '' OR s.kind = ?)", kind, kind).
			Where("strpos(lower(concat_ws(' ', u.display_name, u.login_name, t.name, s.id::text)), lower(?)) > 0", search).
			Order(gorm.Expr("(s.owner_user_id IS NOT DISTINCT FROM ?::uuid) DESC, label, s.id", s.actor.ID)).
			Limit(30).
			Scan(&rows).Error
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
		baseOrders := func() *gorm.DB {
			q := tx.Table("(?) AS orders", creditGrantQuery(tx))
			if search != "" {
				q = q.Where("strpos(lower(concat_ws(' ', id, scope_id, recipient_label, key, event_id)), lower(?)) > 0", search)
			}
			return q
		}
		if err := baseOrders().Select("state, count(*) AS count").Group("state").Order("state").Scan(&out.States).Error; err != nil {
			return err
		}
		for _, group := range out.States {
			if state == "" || group.State == state {
				out.Total += group.Count
			}
		}
		itemsQ := baseOrders()
		if state != "" {
			itemsQ = itemsQ.Where("state = ?", state)
		}
		return itemsQ.Order("(state = 'pending') DESC, created_at DESC, id DESC").
			Limit(limit).
			Offset((page - 1) * limit).
			Scan(&out.Items).Error
	})
	return out, err
}
