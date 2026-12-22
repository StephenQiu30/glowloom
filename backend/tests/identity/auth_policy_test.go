package identity_test

import (
	"context"
	"testing"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type policyStore bool

func (s policyStore) ReadRegistrationEnabled(context.Context) (bool, error) { return bool(s), nil }
func TestPublicAuthPolicyConditions(t *testing.T) {
	for _, tc := range []struct {
		name          string
		enabled, mail bool
		want          bool
		reason        string
	}{
		{"open registration", true, true, true, ""},
		{"operator closed", false, true, false, "registration_closed"},
		{"no mail", true, false, false, "mail_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := identity.NewAuthPolicyQuery(policyStore(tc.enabled), tc.mail).Read(t.Context())
			if err != nil || p.RegistrationEnabled != tc.want || p.ClosedReason != tc.reason || p.TermsVersion != identity.DefaultTermsVersion {
				t.Fatalf("policy=%+v err=%v", p, err)
			}
		})
	}
}
