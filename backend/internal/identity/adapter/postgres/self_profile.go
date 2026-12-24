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

// AvatarAccessFactory binds avatar ownership checks to the profile transaction.
type AvatarAccessFactory func(*gorm.DB) application.AvatarAccess

// SelfProfileStore coordinates current-identity checks and profile updates.
type SelfProfileStore struct {
	db      *gorm.DB
	avatars AvatarAccessFactory
	source  bool
}

// NewSelfProfileStore constructs SelfProfileStore with explicit caller-supplied dependencies.
func NewSelfProfileStore(db *gorm.DB, avatars AvatarAccessFactory) *SelfProfileStore {
	return &SelfProfileStore{db: db, avatars: avatars}
}

// NewSourceSelfProfileStore serves owned account reads/preferences under current
// account/session source heads. Avatar binding needs its separate Media contract;
// this constructor never introduces a remote callback inside the SQL transaction.
func NewSourceSelfProfileStore(db *gorm.DB) *SelfProfileStore {
	return &SelfProfileStore{db: db, source: true}
}

type selfProfileTx struct {
	db      *gorm.DB
	user    domain.User
	avatars application.AvatarAccess
}

func (t *selfProfileTx) Account() domain.User { return t.user }

// lockSelfActor locks user before session and rejects stale principals.
// Sample the injected clock only after the locks: a waiting request may observe
// activity committed by a later request, or expire while it waits.
func lockSelfActor(tx *gorm.DB, actor application.Principal, clock func() time.Time) (domain.User, error) {
	return lockSelfActorWithKeyCompatibility(tx, actor, clock, false)
}

// Notification reads do not change account keys. NO KEY UPDATE keeps current
// authority fenced against revocation while allowing inbox FK KEY SHARE checks.
func lockSelfActorWithKeyCompatibility(tx *gorm.DB, actor application.Principal, clock func() time.Time, keyCompatible bool) (domain.User, error) {
	if actor.ID == uuid.Nil || actor.SessionID == uuid.Nil || actor.CredentialEpoch < 1 {
		return domain.User{}, application.ErrSessionInvalid
	}
	var settings bool
	if err := tx.Table("identity.platform_settings").
		Select("singleton").
		Where("singleton = ?", true).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&settings).Error; err != nil {
		return domain.User{}, err
	}
	if !settings {
		return domain.User{}, application.ErrSessionInvalid
	}
	lockStrength := "UPDATE"
	if keyCompatible {
		lockStrength = "NO KEY UPDATE"
	}
	var row userRow
	account := tx.Model(&userRow{}).
		Where("NOT is_delete AND id = ?", actor.ID).
		Clauses(clause.Locking{Strength: lockStrength}).
		Scan(&row)
	if account.Error != nil {
		return domain.User{}, fmt.Errorf("lock self account: %w", account.Error)
	}
	if account.RowsAffected != 1 {
		return domain.User{}, application.ErrSessionInvalid
	}
	user := row.domainUser()
	var session domain.AuthSession
	r := tx.Table("identity.user_session").
		Select("id, account_id, credential_revision, created_at, last_active_at, absolute_expires_at, persistent, protocol_version, idle_timeout_seconds, refresh_generation, revoked_at, reauth_at, reauth_epoch").
		Where("id = ? AND account_id = ?", actor.SessionID, actor.ID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&session)
	if r.Error != nil {
		return domain.User{}, fmt.Errorf("lock self session: %w", r.Error)
	}
	now := clock().UTC()
	if r.RowsAffected != 1 || !session.Valid(user, now) || user.EmailVerifiedAt.IsZero() || user.SessionEpoch != actor.CredentialEpoch {
		return domain.User{}, application.ErrSessionInvalid
	}
	return user, nil
}

// ProfileTransaction keeps identity checks and profile updates under the same locks.
func (s *SelfProfileStore) ProfileTransaction(ctx context.Context, actor application.Principal, clock func() time.Time, run func(application.SelfProfileTx) error) error {
	runTx := func(tx *gorm.DB) error {
		u, err := lockSelfActor(tx, actor, clock)
		if err != nil {
			return err
		}
		state := &selfProfileTx{db: tx, user: u}
		if s.avatars != nil {
			state.avatars = s.avatars(tx)
		}
		return run(state)
	}
	return s.db.WithContext(ctx).Transaction(runTx)
}
func (t *selfProfileTx) ValidateAvatar(ctx context.Context, id uuid.UUID) error {
	if t.avatars == nil {
		return application.ErrAvatarUnavailable
	}
	return t.avatars.Validate(ctx, t.user.ID, id)
}
func (t *selfProfileTx) SaveProfile(u domain.User, expected int64, now time.Time) error {
	result := t.db.Table(`identity."user"`).
		Where("id = ? AND revision = ?", u.ID, expected).
		Updates(map[string]any{
			"bio":             u.Bio,
			"display_name":    u.DisplayName,
			"avatar_asset_id": u.AvatarAssetID,
			"revision":        u.Revision,
			"update_time":     now,
		})
	if result.Error != nil {
		return fmt.Errorf("save self profile: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	return appendSelfEvent(t.db, u.ID, "profile.updated", now)
}
func (t *selfProfileTx) SavePreferences(u domain.User, expected int64, now time.Time) error {
	result := t.db.Table(`identity."user"`).
		Where("id = ? AND revision = ?", u.ID, expected).
		Updates(map[string]any{
			"canvas_background": u.CanvasBackground,
			"theme":             u.Theme,
			"prompt_suffix":     u.PromptSuffix,
			"revision":          u.Revision,
			"update_time":       now,
		})
	if result.Error != nil {
		return fmt.Errorf("save preferences: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	return appendSelfEvent(t.db, u.ID, "preferences.updated", now)
}
func appendSelfEvent(tx *gorm.DB, user uuid.UUID, action string, now time.Time) error {
	return tx.Create(&securityEventRecord{
		ID:           uuid.New(),
		ActorID:      &user,
		TargetUserID: &user,
		ScopeKind:    "self",
		Action:       action,
		Result:       "success",
		CreatedAt:    now,
	}).Error
}

// SharedProfile selects the current public fields without loading private account data.
func (s *SelfProfileStore) SharedProfile(ctx context.Context, id uuid.UUID) (application.ShareProfileFields, error) {
	var profile application.ShareProfileFields
	result := s.db.WithContext(ctx).Table(`identity."user"`).
		Select("display_name, bio, avatar_asset_id").
		Where("id = ? AND status = ? AND NOT is_delete", id, domain.StatusActive).
		Scan(&profile)
	if result.Error != nil {
		return profile, result.Error
	}
	if result.RowsAffected != 1 {
		return profile, domain.ErrUserNotFound
	}
	return profile, nil
}
