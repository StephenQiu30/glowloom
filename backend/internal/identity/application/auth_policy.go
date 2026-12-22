package application

import "context"

// DefaultTermsVersion is the active legal terms identifier recorded on registration.
const DefaultTermsVersion = "2026-10-15.1"

// AuthPolicyStore supplies the operator's existing registration switch.
type AuthPolicyStore interface {
	ReadRegistrationEnabled(context.Context) (bool, error)
}

// AuthPolicy is public capability information, never a credential or authority grant.
type AuthPolicy struct {
	RegistrationEnabled                               bool
	TermsVersion, AvailableTermsVersion, ClosedReason string
}

// AuthPolicyQuery reports whether public registration is currently available.
type AuthPolicyQuery struct {
	store     AuthPolicyStore
	mailReady bool
}

// NewAuthPolicyQuery constructs a read-only registration policy query.
func NewAuthPolicyQuery(store AuthPolicyStore, mailReady bool) *AuthPolicyQuery {
	return &AuthPolicyQuery{store: store, mailReady: mailReady}
}

// Read returns the effective registration policy without changing settings.
func (q *AuthPolicyQuery) Read(ctx context.Context) (AuthPolicy, error) {
	enabled, err := q.store.ReadRegistrationEnabled(ctx)
	if err != nil {
		return AuthPolicy{}, err
	}
	p := AuthPolicy{
		TermsVersion:          DefaultTermsVersion,
		AvailableTermsVersion: DefaultTermsVersion,
	}
	if !q.mailReady {
		p.ClosedReason = "mail_unavailable"
		return p, nil
	}
	if !enabled {
		p.ClosedReason = "registration_closed"
		return p, nil
	}
	p.RegistrationEnabled = true
	return p, nil
}
