package postgres

import (
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

type authTx struct {
	db              *gorm.DB
	invitationTeams TeamGovernanceFactory
}

// AccountByLogin is retained only for the explicit legacy-account email binding operator.
func (t *authTx) AccountByLogin(key string) (domain.User, error) {
	return t.account(`lower(btrim(login_name::text)) = ?`, key)
}
func (t *authTx) AccountByID(id uuid.UUID) (domain.User, error) {
	return t.account(`id = ?::uuid`, id.String())
}
func (t *authTx) account(where string, value any) (domain.User, error) {
	var row userRow
	r := t.db.Model(&userRow{}).
		Where("NOT is_delete").
		Where(where, value).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if r.Error != nil {
		return domain.User{}, fmt.Errorf("lock authentication account: %w", r.Error)
	}
	if r.RowsAffected == 0 {
		return domain.User{}, domain.ErrUserNotFound
	}
	return row.domainUser(), nil
}
func (t *authTx) UpdateAccount(u domain.User) error {
	r := t.db.Table(`identity."user"`).
		Where("id = ? AND NOT is_delete", u.ID).
		Updates(map[string]any{
			"password_hash":        u.PasswordHash,
			"must_change_password": u.MustChangePassword,
			"password_changed_at":  nullableTime(u.PasswordChangedAt),
			"session_epoch":        u.SessionEpoch,
			"revision":             u.Revision,
			"failed_login_count":   u.FailedLoginCount,
			"locked_until":         nullableTime(u.LockedUntil),
			"last_login_at":        nullableTime(u.LastLoginAt),
			"update_time":          gorm.Expr("now()"),
		})
	if r.Error != nil {
		return fmt.Errorf("update authentication account: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return domain.ErrUserNotFound
	}
	return nil
}
func nullableTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func (t *authTx) Guard(key string) (domain.LoginGuard, error) {
	if err := t.db.Clauses(clause.OnConflict{DoNothing: true}).Create(&loginGuardRecord{LoginKey: key}).Error; err != nil {
		return domain.LoginGuard{}, fmt.Errorf("ensure login guard: %w", err)
	}
	rows, err := t.db.Table("identity.login_guard").
		Select("failure_times, locked_until").
		Where("login_key = ?", key).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Rows()
	if err != nil {
		return domain.LoginGuard{}, fmt.Errorf("lock login guard: %w", err)
	}
	defer func() { _ = rows.Close() }()
	if !rows.Next() {
		return domain.LoginGuard{}, fmt.Errorf("missing login guard")
	}
	var failures []byte
	var locked *time.Time
	if err := rows.Scan(&failures, &locked); err != nil {
		return domain.LoginGuard{}, fmt.Errorf("read login guard: %w", err)
	}
	var timestamps []pgtype.Timestamptz
	if err := pgtype.NewMap().Scan(pgtype.TimestamptzArrayOID, pgtype.TextFormatCode, failures, &timestamps); err != nil {
		return domain.LoginGuard{}, fmt.Errorf("decode login window: %w", err)
	}
	guard := domain.LoginGuard{}
	for _, stamp := range timestamps {
		guard.Failures = append(guard.Failures, stamp.Time)
	}
	if locked != nil {
		guard.LockedUntil = *locked
	}
	return guard, rows.Err()
}
func (t *authTx) SaveGuard(key string, g domain.LoginGuard) error {
	stamps := make([]pgtype.Timestamptz, len(g.Failures))
	for i, value := range g.Failures {
		stamps[i] = pgtype.Timestamptz{Time: value, Valid: true}
	}
	encoded, err := pgtype.NewMap().Encode(pgtype.TimestamptzArrayOID, pgtype.TextFormatCode, stamps, nil)
	if err != nil {
		return fmt.Errorf("encode login window: %w", err)
	}
	if err := t.db.Table("identity.login_guard").
		Where("login_key = ?", key).
		Updates(map[string]any{
			"failure_times": gorm.Expr("?::timestamptz[]", string(encoded)),
			"locked_until":  nullableTime(g.LockedUntil),
		}).Error; err != nil {
		return fmt.Errorf("save login guard: %w", err)
	}
	return nil
}
func (t *authTx) SessionByHash(hash []byte, lock bool) (domain.AuthSession, error) {
	q := t.db.Table("identity.user_session").Where("token_hash = ?", hash)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var session domain.AuthSession
	r := q.Scan(&session)
	if r.Error != nil {
		return domain.AuthSession{}, fmt.Errorf("read authentication session: %w", r.Error)
	}
	if r.RowsAffected == 0 {
		return domain.AuthSession{}, application.ErrSessionInvalid
	}
	return session, nil
}

func (t *authTx) SetSessionSecurity(id uuid.UUID, csrfHash []byte) error {
	if err := t.db.Table("identity.user_session").Where("id = ?", id).Update("csrf_hash", csrfHash).Error; err != nil {
		return fmt.Errorf("update authentication session: %w", err)
	}
	return nil
}

func (t *authTx) ReauthenticateSession(id uuid.UUID, epoch int64, now time.Time) error {
	if err := t.db.Table("identity.user_session").
		Where("id = ? AND revoked_at IS NULL", id).
		Updates(map[string]any{"reauth_at": now, "reauth_epoch": epoch}).Error; err != nil {
		return fmt.Errorf("update authentication session: %w", err)
	}
	return nil
}
func (t *authTx) InsertSession(s domain.AuthSession) error {
	if err := t.db.Create(&userSessionRecord{
		ID:                 s.ID,
		AccountID:          s.AccountID,
		TokenHash:          s.TokenHash,
		CredentialRevision: s.CredentialRevision,
		CreatedAt:          s.CreatedAt,
		LastActiveAt:       s.LastActiveAt,
		AbsoluteExpiresAt:  s.AbsoluteExpiresAt,
		Persistent:         s.Persistent,
		ProtocolVersion:    s.ProtocolVersion,
		IdleTimeoutSeconds: s.IdleTimeoutSeconds,
		RefreshGeneration:  s.RefreshGeneration,
	}).Error; err != nil {
		return fmt.Errorf("insert authentication session: %w", err)
	}
	return nil
}
func (t *authTx) TouchSession(id uuid.UUID, now time.Time) error {
	if err := t.db.Table("identity.user_session").Where("id = ?", id).Update("last_active_at", now).Error; err != nil {
		return fmt.Errorf("update authentication session: %w", err)
	}
	return nil
}
func (t *authTx) RevokeSession(account, id uuid.UUID, now time.Time) error {
	return revokeSessions(t.db, account, &id, nil, now)
}
func (t *authTx) RevokeAccountSessions(account uuid.UUID, now time.Time) error {
	return revokeSessions(t.db, account, nil, nil, now)
}
func (t *authTx) AppendAuthEvent(account uuid.UUID, action string, now time.Time) error {
	var actor *uuid.UUID
	if account != uuid.Nil {
		actor = &account
	}
	if err := t.db.Create(&authEventRecord{
		ID:        uuid.New(),
		AccountID: actor,
		Action:    action,
		CreatedAt: now,
	}).Error; err != nil {
		return fmt.Errorf("append authentication event: %w", err)
	}
	return nil
}

var _ application.AuthTx = (*authTx)(nil)
