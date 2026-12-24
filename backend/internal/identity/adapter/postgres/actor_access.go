package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// CheckSession retains identity/session locks in the caller's content transaction.
// A connection-pool call is rejected because releasing the locks before a write
// would allow a concurrent revocation to race the authorization decision.
func (s *Store) CheckSession(ctx context.Context, actor application.Principal, clock func() time.Time) error {
	if s == nil || s.db == nil || s.db.Statement == nil {
		return application.ErrSessionInvalid
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return application.ErrSessionInvalid
	}
	_, err := lockSelfActor(s.db.WithContext(ctx), actor, clock)
	return err
}

// CheckRecentSession requires a password proof bound to this live session and epoch.
func (s *Store) CheckRecentSession(ctx context.Context, actor application.Principal, clock func() time.Time) error {
	if err := s.CheckSession(ctx, actor, clock); err != nil {
		return err
	}
	u, err := (&authTx{db: s.db.WithContext(ctx)}).AccountByID(actor.ID)
	if err != nil {
		return err
	}
	var session domain.AuthSession
	if err := s.db.WithContext(ctx).Table("identity.user_session").
		Where("id = ? AND account_id = ?", actor.SessionID, actor.ID).
		Scan(&session).Error; err != nil {
		return err
	}
	if !session.RecentlyAuthenticated(u, clock().UTC()) {
		return application.ErrReauthenticationRequired
	}
	return nil
}

// CheckActive rechecks availability without granting any content or team role.
func (s *Store) CheckActive(ctx context.Context, id uuid.UUID) error {
	var row struct{ ID uuid.UUID }
	err := activeAccount(s.db.WithContext(ctx), id).Select("id").
		Where("email_key IS NOT NULL AND email_verified_at IS NOT NULL").
		Clauses(clause.Locking{Strength: "SHARE"}).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return application.ErrForbidden
	}
	if err != nil {
		return fmt.Errorf("read actor availability: %w", err)
	}
	return nil
}

func activeAccount(tx *gorm.DB, id uuid.UUID) *gorm.DB {
	return tx.Table("identity.user").Where("id = ? AND status = ? AND NOT is_delete", id, "active")
}

// AccountEpochs are the live account revisions used by downstream authority fences.
type AccountEpochs struct {
	SessionEpoch  int64
	PlatformEpoch int64
}

// ReadActiveAccountEpochs returns the accepted actor's live authority versions.
func (s *Store) ReadActiveAccountEpochs(ctx context.Context, id uuid.UUID) (AccountEpochs, error) {
	var epochs AccountEpochs
	err := activeAccount(s.db.WithContext(ctx), id).Select("session_epoch, platform_epoch").Take(&epochs).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return epochs, application.ErrForbidden
	}
	return epochs, err
}

// AccountDisplayNames projects Identity-owned names for an authorized business read.
func AccountDisplayNames(tx *gorm.DB) *gorm.DB {
	return tx.Table("identity.user").Select("id, display_name")
}

// CheckPlatformSession reuses current session checks and adds exact platform epoch authority.
func (s *Store) CheckPlatformSession(ctx context.Context, a application.Principal, clock func() time.Time) error {
	if err := s.CheckSession(ctx, a, clock); err != nil {
		return err
	}
	u, err := (&authTx{db: s.db.WithContext(ctx)}).AccountByID(a.ID)
	if err != nil {
		return err
	}
	if u.PlatformRole != "platform_admin" || u.PlatformEpoch != a.PlatformEpoch {
		return application.ErrForbidden
	}
	return nil
}

// LockActivePlatformAdmin retains the acting account's role through a durable action.
func (s *Store) LockActivePlatformAdmin(ctx context.Context, accountID uuid.UUID) (bool, error) {
	if s == nil || s.db == nil || s.db.Statement == nil {
		return false, application.ErrSessionInvalid
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, application.ErrSessionInvalid
	}
	var present int
	result := s.db.WithContext(ctx).Table(`identity."user"`).
		Select("1").
		Where("id = ? AND platform_role = ? AND status = ? AND NOT is_delete", accountID, "platform_admin", "active").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&present)
	return result.RowsAffected == 1, result.Error
}
