package application

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/google/uuid"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// TeamCreditBook shares the governance transaction, including the audit write.
type TeamCreditBook interface {
	Page(scope, self uuid.UUID, f billing.TeamCreditFilter) (billing.TeamCreditPage, error)
	Change(uuid.UUID, billing.CreditChange) (before, after billing.MemberCredit, changed bool, err error)
}

// TeamCredits resolves the path team independently of the selected creation scope.
func (s *Teams) TeamCredits(ctx context.Context, actor identity.Principal, teamID uuid.UUID, f billing.TeamCreditFilter) (billing.TeamCreditPage, bool, error) {
	var page billing.TeamCreditPage
	var manager bool
	if f.Limit == 0 {
		f.Limit = 25
	}
	if f.Limit < 1 || f.Limit > 100 || !f.From.IsZero() && !f.Until.IsZero() && !f.From.Before(f.Until) {
		return page, false, ErrInvalidTeam
	}
	err := s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		team, err := tx.LoadTeam(teamID)
		if err != nil {
			return err
		}
		if team.GovernanceBlocked || tx.Credits() == nil {
			return ErrTeamForbidden
		}
		manager = team.ManagesTeam()
		self := uuid.Nil
		if !manager {
			if f.ActorID != uuid.Nil && f.ActorID != actor.ID || f.Cursor != uuid.Nil || f.ProjectID != uuid.Nil || f.RequestID != uuid.Nil || !f.From.IsZero() || !f.Until.IsZero() {
				return ErrTeamForbidden
			}
			self = actor.ID
		}
		page, err = tx.Credits().Page(team.ScopeID, self, f)
		return err
	})
	return page, manager, err
}

// ChangeCredit requires both the current membership revision and the latest
// limit revision. No one can adjust themselves, an owner or a read-only seat.
func (s *Teams) ChangeCredit(ctx context.Context, actor identity.Principal, teamID uuid.UUID, c billing.CreditChange) error {
	c.OperatorID = actor.ID
	c.Reason = strings.TrimSpace(c.Reason)
	if c.MemberRevision < 1 || c.Revision < 0 || c.CommandID == uuid.Nil || c.ActorID == uuid.Nil || !validTeamText(c.Reason, 5, 500) {
		return ErrInvalidTeam
	}
	return s.store.TeamTransaction(ctx, actor, s.now, func(tx TeamTx) error {
		team, err := tx.LoadTeam(teamID)
		if err != nil {
			return err
		}
		if !team.ManagesTeam() || !team.Writable() || c.ActorID == actor.ID || tx.Credits() == nil {
			return ErrTeamForbidden
		}
		member, err := tx.Member(teamID, c.ActorID)
		if err != nil {
			return err
		}
		if !team.CanManageRole(member.Role) || member.Role == TeamViewer {
			return ErrTeamForbidden
		}
		if member.Revision != c.MemberRevision {
			return ErrTeamRevisionConflict
		}
		if member.Status != "active" || !member.AccountAvailable {
			return ErrTeamStateConflict
		}
		before, after, changed, err := tx.Credits().Change(team.ScopeID, c)
		switch {
		case errors.Is(err, billing.ErrCreditChange):
			return ErrInvalidTeam
		case errors.Is(err, billing.ErrCreditRevision):
			return ErrTeamRevisionConflict
		case err != nil || !changed:
			return err
		}
		return tx.AppendTeamEvent(teamID, &c.ActorID, "member.credit_"+c.Action, c.Reason, s.now().UTC(), CreditPolicyDiff(before, after))
	})
}

// CreditPolicyDiff limits policy audit data to the two editable restrictions.
func CreditPolicyDiff(before, after billing.MemberCredit) map[string]string {
	return map[string]string{
		"previous_ceiling": creditCeiling(before.Ceiling), "ceiling": creditCeiling(after.Ceiling),
		"previous_paused": strconv.FormatBool(before.Paused), "paused": strconv.FormatBool(after.Paused),
	}
}

func creditCeiling(value *int64) string {
	if value == nil {
		return "unlimited"
	}
	return strconv.FormatInt(*value, 10)
}
