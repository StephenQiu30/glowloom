package postgres

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// No membership timestamp or calendar period is used for cumulative limits.
// The latest policy stays with the scope and the initiating account.
// Keep both the original settlement and its reversal: only the settlement closes the hold.
const creditProjection = `
 LEFT JOIN LATERAL (
    SELECT c.revision,c.ceiling,c.paused FROM ai.member_credit_change c
    WHERE c.scope_id=s.id AND c.actor_id=m.user_id ORDER BY c.revision DESC LIMIT 1
 ) policy ON true
 LEFT JOIN LATERAL (
    SELECT sum(e.spent_delta) AS spent,sum(e.held_delta) AS held,
        sum(e.spent_delta) FILTER (WHERE e.kind='settle' AND e.created_at>=date_trunc('day',transaction_timestamp(),'Asia/Shanghai')
          AND NOT EXISTS(SELECT 1 FROM ai.money_event x WHERE x.kind='correction' AND x.request_id=e.request_id)) AS today
    FROM ai.money_event e WHERE e.scope_id=s.id AND e.actor_id=m.user_id
 ) usage ON true `

const creditColumns = `m.user_id AS actor_id, coalesce(policy.revision,0) AS revision,
 policy.ceiling,coalesce(policy.paused,false) AS paused, coalesce(usage.spent,0) AS spent,
 coalesce(usage.held,0) AS held, coalesce(usage.today,0) AS today`

// ReadMemberCredit is called in the caller's authorized snapshot. A read-only
// member retains personal usage but has no spendable credits.
func ReadMemberCredit(tx *gorm.DB, scope, actor uuid.UUID) (billing.MemberCredit, bool, error) {
	var row struct {
		billing.MemberCredit
		Writable bool
	}
	r := tx.Table("workspace.creation_scope AS s").
		Select(creditColumns+`, (m.status = 'active' AND m.role IN ('member','team_admin','team_owner')
			AND t.status = 'active' AND NOT t.governance_blocked) AS writable`).
		Joins("JOIN workspace.team t ON t.id = s.team_id").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id AND m.user_id = ?", actor).
		Joins(creditProjection).
		Where("s.id = ? AND s.kind = ?", scope, "team").
		Scan(&row)
	if r.Error != nil {
		return row.MemberCredit, false, r.Error
	}
	if r.RowsAffected != 1 {
		return row.MemberCredit, false, domain.ErrForbidden
	}
	if row.Held < 0 {
		return row.MemberCredit, false, domain.ErrBudget
	}
	return row.MemberCredit, row.Writable, nil
}

// spendable limits account availability for both quotations and authorizations.
// The caller locks the account first when it is about to post a movement.
func spendable(tx *gorm.DB, scope, actor uuid.UUID, available int64, request int64) (int64, error) {
	var team bool
	if err := tx.Table("workspace.creation_scope").
		Select("kind = 'team'").
		Where("id = ?", scope).
		Row().Scan(&team); err != nil {
		return 0, err
	}
	if !team {
		return available, nil
	}
	member, writable, err := ReadMemberCredit(tx, scope, actor)
	if err != nil {
		return 0, err
	}
	if !writable {
		if request > 0 {
			return 0, domain.ErrBudget
		}
		return 0, nil
	}
	if request > 0 && member.Paused {
		return 0, domain.ErrMemberPaused
	}
	if request > 0 && member.Available(request) < request {
		return member.Available(available), domain.ErrMemberLimit
	}
	return member.Available(available), nil
}

func checkMemberSpend(tx *gorm.DB, scope, actor uuid.UUID, amount int64) error {
	if amount == 0 {
		return nil
	}
	_, err := spendable(tx, scope, actor, amount, amount)
	return err
}

// AvailableCredits reports the tightest allowance, net of existing holds.
func AvailableCredits(ctx context.Context, tx *gorm.DB, scope, actor, project, run uuid.UUID) (int64, error) {
	available, _, err := CreditAvailability(ctx, tx, scope, actor, project, run, 0)
	return available, err
}

// CreditAvailability explains a blocked quote without exposing the account
// balance or any other member's activity. A confirmation always checks again.
func CreditAvailability(ctx context.Context, tx *gorm.DB, scope, actor, project, run uuid.UUID, request int64) (int64, string, error) {
	tx = tx.WithContext(ctx)
	var balance, available int64
	balanceSub := tx.Table("(SELECT 1) AS _").
		Select("coalesce((SELECT available FROM ai.account WHERE scope_id = ?), 0) AS balance", scope)
	err := tx.Table("(?) AS a", balanceSub).
		Select("balance, least(balance, (SELECT min(greatest(0, limit_credits - held - spent)) FROM ai.budget WHERE scope_id = ? AND id IN ?))",
			scope, []uuid.UUID{project, run}).
		Row().Scan(&balance, &available)
	if err != nil {
		return 0, "", err
	}
	available, err = spendable(tx, scope, actor, available, request)
	switch {
	case errors.Is(err, domain.ErrMemberPaused):
		return 0, "member_spending_paused", nil
	case errors.Is(err, domain.ErrMemberLimit):
		return available, "member_limit_exceeded", nil
	case errors.Is(err, domain.ErrBudget):
		return 0, "budget_insufficient", nil
	case err != nil:
		return 0, "", err
	case request > balance:
		return available, "credits_insufficient", nil
	case request > available:
		return available, "budget_insufficient", nil
	default:
		return available, "", nil
	}
}

// Lock original eligibility before the wallet, even in an asynchronous worker.
// A revoked actor can still close the existing hold, never authorize an overage.
func allowExtraCharge(tx *gorm.DB, scope, actor uuid.UUID, project *uuid.UUID) (bool, error) {
	teamCheck := tx.Table("workspace.team AS t").
		Select("1").
		Joins("JOIN workspace.team_member m ON m.team_id = t.id").
		Where("t.id = s.team_id AND m.user_id = u.id AND m.status = ? AND m.role IN ? AND t.status = ? AND NOT t.governance_blocked",
			"active", []string{"member", "team_admin", "team_owner"}, "active").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "t, m", Raw: true}})
	var matched struct{ One int }
	r := tx.Table("workspace.creation_scope AS s").
		Select("1 AS one").
		Joins(`JOIN identity."user" u ON u.id = ?`, actor).
		Where("s.id = ? AND u.status = ? AND NOT u.is_delete", scope, "active").
		Where("(s.kind = ? AND s.owner_user_id = u.id) OR (s.kind = ? AND u.email_verified_at IS NOT NULL AND EXISTS (?))",
			"personal", "team", teamCheck).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "u", Raw: true}}).
		Limit(1).
		Scan(&matched)
	if r.Error != nil || r.RowsAffected == 0 || project == nil {
		return r.RowsAffected > 0, r.Error
	}
	var projMatched struct{ One int }
	r = tx.Table("workspace.project").
		Select("1 AS one").
		Where("id = ? AND owner_scope_id = ? AND status = ? AND NOT is_delete", *project, scope, "active").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Limit(1).
		Scan(&projMatched)
	return r.RowsAffected > 0, r.Error
}
