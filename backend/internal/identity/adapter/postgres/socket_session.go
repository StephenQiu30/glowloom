package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// SocketSession is local to one read-only admission. The project resolver
// must see the exact account and session locked for the Access proof.
type SocketSession struct {
	tx      *gorm.DB
	user    domain.User
	session domain.AuthSession
	active  bool
}

// NewSocketSession binds one credential lookup to the admission transaction.
func NewSocketSession(tx *gorm.DB) *SocketSession { return &SocketSession{tx: tx} }

// Close discards all identity facts before the admission transaction ends.
func (s *SocketSession) Close() { *s = SocketSession{} }

// In refuses to share session facts with a different transaction.
func (s *SocketSession) In(tx *gorm.DB) *SocketSession {
	if s == nil || tx == nil || tx.Statement == nil || s.tx == nil || s.tx.Statement == nil {
		return nil
	}
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok || tx.Statement.ConnPool != s.tx.Statement.ConnPool {
		return nil
	}
	return s
}

// LockSocketSession takes the same settings → account → session locks as
// content admission. Each materialized step depends on the preceding lock.
// A shared settings lock fences governance changes while allowing other readers.
func (s *SocketSession) LockSocketSession(ctx context.Context, account, session uuid.UUID) (domain.User, domain.AuthSession, error) {
	if s == nil || s.In(s.tx) == nil || account == uuid.Nil || session == uuid.Nil || s.user.ID != uuid.Nil {
		return domain.User{}, domain.AuthSession{}, application.ErrSessionInvalid
	}
	var row struct {
		domain.AuthSession          `gorm:"embedded"`
		OrgID                       uuid.UUID
		LoginName, DisplayName      string
		PlatformRole, Status        string
		PlatformEpoch, SessionEpoch int64
		EmailVerifiedAt             time.Time
		HasEmail                    bool
	}
	r := s.tx.WithContext(ctx).Raw(`WITH settings AS MATERIALIZED (
 SELECT singleton FROM identity.platform_settings WHERE singleton FOR SHARE
), account AS MATERIALIZED (
 SELECT u.id,u.org_id,u.login_name,u.display_name,u.platform_role,u.status,u.platform_epoch,
        u.session_epoch,u.email_verified_at,u.email_key IS NOT NULL AS has_email
 FROM settings JOIN identity."user" u ON u.id=? AND NOT u.is_delete FOR UPDATE OF u
), bound AS MATERIALIZED (
 SELECT s.id,s.account_id,s.credential_revision,s.created_at,s.last_active_at,s.absolute_expires_at,
        s.persistent,s.protocol_version,s.idle_timeout_seconds,s.revoked_at,s.csrf_hash
 FROM account a JOIN identity.user_session s ON s.account_id=a.id AND s.id=? FOR UPDATE OF s
)
SELECT a.org_id,a.login_name,a.display_name,a.platform_role,a.status,a.platform_epoch,a.session_epoch,
       a.email_verified_at,a.has_email,b.*
FROM settings LEFT JOIN account a ON true LEFT JOIN bound b ON b.account_id=a.id`, account, session).Scan(&row)
	if r.Error != nil {
		return domain.User{}, domain.AuthSession{}, fmt.Errorf("lock socket session: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return domain.User{}, domain.AuthSession{}, application.ErrRegistrationUnavailable
	}
	if row.ID != session || row.AccountID != account {
		return domain.User{}, domain.AuthSession{}, application.ErrSessionInvalid
	}
	s.user = domain.User{
		ID: account, OrgID: row.OrgID, LoginName: row.LoginName, DisplayName: row.DisplayName,
		PlatformRole: row.PlatformRole, Status: domain.Status(row.Status), PlatformEpoch: row.PlatformEpoch,
		SessionEpoch: row.SessionEpoch, EmailVerifiedAt: row.EmailVerifiedAt,
	}
	s.active = row.HasEmail && !row.EmailVerifiedAt.IsZero() && s.user.Status == domain.StatusActive
	s.session = row.AuthSession
	return s.user, s.session, nil
}

// CheckSession resamples expiry when the workspace acquires its locks.
func (s *SocketSession) CheckSession(ctx context.Context, actor application.Principal, clock func() time.Time) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if s == nil || actor.ID != s.user.ID || actor.SessionID != s.session.ID || actor.CredentialEpoch != s.user.SessionEpoch ||
		actor.PlatformEpoch != s.user.PlatformEpoch || s.session.ProtocolVersion != 2 || s.user.EmailVerifiedAt.IsZero() || !s.session.Valid(s.user, clock().UTC()) {
		return application.ErrSessionInvalid
	}
	return nil
}

// CheckActive applies the same eligibility rule as Store.CheckActive.
func (s *SocketSession) CheckActive(ctx context.Context, id uuid.UUID) error {
	if s == nil || s.user.ID != id || !s.active {
		return application.ErrForbidden
	}
	return ctx.Err()
}
