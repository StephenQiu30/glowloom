package billing_test

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

func TestMemberCreditKeepsUsageWhenChangingCeiling(t *testing.T) {
	member := domain.MemberCredit{ActorID: uuid.New(), Spent: 450, Held: 150}
	operator := uuid.New()
	change := func(action string, amount int64) (domain.MemberCredit, error) {
		return member.Apply(domain.CreditChange{
			CommandID: uuid.New(), OperatorID: operator, ActorID: member.ActorID,
			Revision: member.Revision, Action: action, Amount: &amount,
		})
	}
	low, err := change("set", 400)
	require.NoError(t, err)
	require.Zero(t, low.Available(1000))
	require.Equal(t, member.Spent, low.Spent)
	require.Equal(t, member.Held, low.Held)
	member = low

	atLimit, err := change("add", domain.MaxWholeCredits-400)
	require.NoError(t, err)
	require.Equal(t, domain.MaxWholeCredits, *atLimit.Ceiling)
	require.Equal(t, domain.MaxWholeCredits-600, atLimit.Available(domain.MaxWholeCredits))
	member = atLimit
	for _, action := range []string{"add", "set"} {
		amount := int64(1)
		if action == "set" {
			amount += domain.MaxWholeCredits
		}
		unchanged, err := change(action, amount)
		require.ErrorIs(t, err, domain.ErrCreditChange)
		require.Equal(t, atLimit, unchanged)
	}
}
