package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// EmailChangeStore serializes address reservation with all other identity writes.
type EmailChangeStore struct {
	db     *gorm.DB
	source bool
}

// NewEmailChangeStore binds account operations to the supplied transaction boundary.
func NewEmailChangeStore(db *gorm.DB) *EmailChangeStore { return &EmailChangeStore{db: db} }

// NewSourceEmailChangeStore requires the actual restricted Identity root pool.
func NewSourceEmailChangeStore(db *gorm.DB) *EmailChangeStore {
	return &EmailChangeStore{db: db, source: true}
}

type emailChangeTx struct {
	*emailAuthTx
	user    domain.User
	session domain.AuthSession
}

func (t *emailChangeTx) Account() domain.User        { return t.user }
func (t *emailChangeTx) Session() domain.AuthSession { return t.session }

// EmailChangeTransaction follows settings -> account -> session -> proof lock order.
func (s *EmailChangeStore) EmailChangeTransaction(ctx context.Context, a application.Principal, clock func() time.Time, run func(application.EmailChangeTx) error) error {
	runTx := func(tx *gorm.DB) error {
		base := &emailAuthTx{authTx: &authTx{db: tx}}
		if _, err := base.RegistrationEnabled(); err != nil {
			return err
		}
		u, err := lockSelfActor(tx, a, clock)
		if err != nil {
			return err
		}
		var session domain.AuthSession
		if err := tx.Table("identity.user_session").Where("id = ?", a.SessionID).Scan(&session).Error; err != nil {
			return err
		}
		return run(&emailChangeTx{emailAuthTx: base, user: u, session: session})
	}
	return s.db.WithContext(ctx).Transaction(runTx)
}
func (t *emailChangeTx) ProofSubmitted(id uuid.UUID) (bool, error) {
	var count int64
	err := t.db.Table("identity.mail_delivery").
		Where("challenge_id = ? AND status IN ?", id, []string{"submitted", "delivered"}).
		Limit(1).
		Count(&count).Error
	return count > 0, err
}
func (t *emailChangeTx) RevokeEmailChanges(now time.Time) error {
	return t.db.Table("identity.auth_challenge").
		Where("user_id = ? AND purpose IN ? AND revoked_at IS NULL", t.user.ID, []string{"email_old", "email_new"}).
		Update("revoked_at", now).Error
}
func (t *emailChangeTx) ChangeEmail(email string, revision int64, now time.Time) error {
	r := t.db.Table(`identity."user"`).
		Where("id = ? AND revision = ? AND NOT is_delete", t.user.ID, revision).
		Updates(map[string]any{
			"email_key":         email,
			"email_verified_at": now,
			"email_version":     gorm.Expr("email_version + 1"),
			"session_epoch":     gorm.Expr("session_epoch + 1"),
			"revision":          gorm.Expr("revision + 1"),
			"update_time":       now,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	if err := t.RevokeAccountSessions(t.user.ID, now); err != nil {
		return err
	}
	if err := t.db.Table("identity.auth_challenge").
		Where("user_id = ? AND revoked_at IS NULL", t.user.ID).
		Update("revoked_at", now).Error; err != nil {
		return err
	}
	return appendSelfEvent(t.db, t.user.ID, "email.changed", now)
}
