package postgres

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

// TeamCreditBook is bound to the workspace transaction after session and
// membership locks. It never distributes funds or updates membership.
type TeamCreditBook struct{ tx *gorm.DB }

// NewTeamCreditBook uses the transaction that authorized the caller.
func NewTeamCreditBook(tx *gorm.DB) *TeamCreditBook { return &TeamCreditBook{tx: tx} }

// OwnerPolicy reads only the current restrictions under the team's management lock.
// The absence of any revision means unrestricted usage.
func (b *TeamCreditBook) OwnerPolicy(scope, actor uuid.UUID) (billing.MemberCredit, error) {
	var policy billing.MemberCredit
	err := b.tx.Table("ai.member_credit_change").
		Select("revision, ceiling, paused").
		Where("scope_id = ? AND actor_id = ?", scope, actor).
		Order("revision DESC").
		Limit(1).
		Scan(&policy).Error
	return policy, err
}

// Change serializes both new holds and adjustments behind the same account.
// Idempotent replays do not create a second revision, notification or audit.
func (b *TeamCreditBook) Change(scope uuid.UUID, c billing.CreditChange) (before, after billing.MemberCredit, changed bool, err error) {
	tx := b.tx
	if err = ensureAccount(tx, scope); err != nil {
		return
	}
	var account walletBalance
	if err = lockWallet(tx, scope, &account); err != nil {
		return
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	var prior struct{ CommandHash string }
	r := tx.Table("ai.member_credit_change").
		Select("command_hash").
		Where("scope_id = ? AND operator_id = ? AND command_id = ?", scope, c.OperatorID, c.CommandID).
		Scan(&prior)
	if r.Error != nil {
		return before, after, false, r.Error
	}
	if r.RowsAffected > 0 {
		if prior.CommandHash != digest {
			return before, after, false, billing.ErrCreditRevision
		}
		return
	}
	before, _, err = ReadMemberCredit(tx, scope, c.ActorID)
	if err != nil {
		return
	}
	after, err = before.Apply(c)
	if err != nil {
		return
	}
	err = tx.Table("ai.member_credit_change").Create(map[string]any{
		"scope_id":     scope,
		"actor_id":     c.ActorID,
		"revision":     after.Revision,
		"ceiling":      after.Ceiling,
		"paused":       after.Paused,
		"operator_id":  c.OperatorID,
		"command_id":   c.CommandID,
		"command_hash": digest,
		"action":       c.Action,
		"reason":       c.Reason,
	}).Error
	if err != nil {
		return
	}
	// The account version drives existing live wallet refreshes. No money event is posted.
	err = tx.Table("ai.account").
		Where("scope_id = ?", scope).
		Update("version", gorm.Expr("version + 1")).Error
	return before, after, err == nil, err
}

// Page reads one consistent view of the bounded team directory and its ledger.
// When self is set no team totals or other actors leave this adapter.
func (b *TeamCreditBook) Page(scope, self uuid.UUID, f billing.TeamCreditFilter) (billing.TeamCreditPage, error) {
	var page billing.TeamCreditPage
	var balance walletBalance
	if err := b.tx.Table("ai.account").
		Select("available, held").
		Where("scope_id = ?", scope).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&balance).Error; err != nil {
		return page, err
	}
	page.Available, page.Held = balance.Available, balance.Held
	if self != uuid.Nil {
		m, writable, err := ReadMemberCredit(b.tx, scope, self)
		if err != nil {
			return billing.TeamCreditPage{}, err
		}
		page.Members = []billing.MemberCredit{m}
		page.Available, page.Held = m.Available(page.Available), m.Held
		if !writable {
			page.Available = 0
		}
		return page, nil
	}
	err := b.tx.Table("workspace.creation_scope AS s").
		Select(creditColumns).
		Joins("JOIN workspace.team_member m ON m.team_id = s.team_id").
		Joins(creditProjection).
		Where("s.id = ? AND s.kind = ? AND m.status IN ?", scope, "team", []string{"active", "suspended"}).
		Order("m.joined_at, m.user_id").
		Scan(&page.Members).Error
	if err != nil {
		return page, err
	}
	q := b.tx.Table("ai.money_event e").
		Select(`e.id,e.actor_id,e.request_id,e.kind,e.available_delta,e.held_delta,e.spent_delta,e.created_at,
			r.project_id,r.state,r.contract->>'capability' AS capability`).
		Joins("LEFT JOIN ai.request r ON r.scope_id=e.scope_id AND r.id=e.request_id").
		Where("e.scope_id=?", scope)
	if f.ActorID != uuid.Nil {
		q = q.Where("e.actor_id=?", f.ActorID)
	}
	if f.RequestID != uuid.Nil {
		q = q.Where("e.request_id=?", f.RequestID)
	}
	if f.ProjectID != uuid.Nil {
		q = q.Where("r.project_id=?", f.ProjectID)
	}
	if !f.From.IsZero() {
		q = q.Where("e.created_at>=?", f.From)
	}
	if !f.Until.IsZero() {
		q = q.Where("e.created_at<?", f.Until)
	}
	if f.Cursor != uuid.Nil {
		q = q.Where("(e.created_at,e.id)<(SELECT created_at,id FROM ai.money_event WHERE scope_id=? AND id=?)", scope, f.Cursor)
	}
	if err := q.Order("e.created_at DESC,e.id DESC").Limit(f.Limit + 1).Scan(&page.Entries).Error; err != nil {
		return page, err
	}
	if len(page.Entries) > f.Limit {
		page.Entries = page.Entries[:f.Limit]
		page.Next = &page.Entries[f.Limit-1].ID
	}
	return page, nil
}
