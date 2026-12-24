package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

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
	tx := s.tx.WithContext(ctx)
	var settings struct{ Singleton bool }
	if r := tx.Table("identity.platform_settings").
		Select("singleton").
		Where("singleton = ?", true).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&settings); r.Error != nil {
		return domain.User{}, domain.AuthSession{}, fmt.Errorf("lock socket session: %w", r.Error)
	} else if r.RowsAffected != 1 {
		return domain.User{}, domain.AuthSession{}, application.ErrRegistrationUnavailable
	}
	var acct struct {
		OrgID                       uuid.UUID
		LoginName, DisplayName      string
		PlatformRole, Status        string
		PlatformEpoch, SessionEpoch int64
		EmailVerifiedAt             time.Time
		HasEmail                    bool
	}
	if r := tx.Table(`identity."user" AS u`).
		Select("u.org_id, u.login_name, u.display_name, u.platform_role, u.status, u.platform_epoch, u.session_epoch, u.email_verified_at, u.email_key IS NOT NULL AS has_email").
		Where("u.id = ? AND NOT u.is_delete", account).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&acct); r.Error != nil {
		return domain.User{}, domain.AuthSession{}, fmt.Errorf("lock socket session: %w", r.Error)
	} else if r.RowsAffected != 1 {
		return domain.User{}, domain.AuthSession{}, application.ErrSessionInvalid
	}
	var sess domain.AuthSession
	if r := tx.Table("identity.user_session AS s").
		Select("s.id, s.account_id, s.credential_revision, s.created_at, s.last_active_at, s.absolute_expires_at, s.persistent, s.protocol_version, s.idle_timeout_seconds, s.revoked_at, s.csrf_hash").
		Where("s.account_id = ? AND s.id = ?", account, session).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&sess); r.Error != nil {
		return domain.User{}, domain.AuthSession{}, fmt.Errorf("lock socket session: %w", r.Error)
	} else if r.RowsAffected != 1 || sess.ID != session || sess.AccountID != account {
		return domain.User{}, domain.AuthSession{}, application.ErrSessionInvalid
	}
	s.user = domain.User{
		ID: account, OrgID: acct.OrgID, LoginName: acct.LoginName, DisplayName: acct.DisplayName,
		PlatformRole: acct.PlatformRole, Status: domain.Status(acct.Status), PlatformEpoch: acct.PlatformEpoch,
		SessionEpoch: acct.SessionEpoch, EmailVerifiedAt: acct.EmailVerifiedAt,
	}
	s.active = acct.HasEmail && !acct.EmailVerifiedAt.IsZero() && s.user.Status == domain.StatusActive
	s.session = sess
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
