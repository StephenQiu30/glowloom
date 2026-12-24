package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// SessionDirectoryStore checks current identity before listing or revoking sessions.
type SessionDirectoryStore struct{ db *gorm.DB }

// NewSessionDirectoryStore constructs SessionDirectoryStore with explicit caller-supplied dependencies.
func NewSessionDirectoryStore(db *gorm.DB) *SessionDirectoryStore {
	return &SessionDirectoryStore{db: db}
}

// ListSelfSessions returns only valid sessions belonging to the actor.
func (s *SessionDirectoryStore) ListSelfSessions(ctx context.Context, actor application.Principal, clock func() time.Time) ([]application.SessionSummary, error) {
	out := []application.SessionSummary{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockSelfActor(tx, actor, clock); err != nil {
			return err
		}
		now := clock().UTC()
		return tx.Table("identity.user_session AS s").
			Select("id, id = ? AS current, device_summary, created_at, last_active_at, absolute_expires_at", actor.SessionID).
			Where("account_id = ? AND credential_revision = ? AND revoked_at IS NULL", actor.ID, actor.CredentialEpoch).
			Where("NOT EXISTS (SELECT 1 FROM identity.pending_session p WHERE p.session_id = s.id)").
			Where("created_at <= ? AND last_active_at <= ?", now, now).
			Where("((protocol_version = 1 AND last_active_at + interval '12 hours' > ?) OR (protocol_version = 2 AND idle_timeout_seconds > 0 AND last_active_at + idle_timeout_seconds * interval '1 second' > ?))", now, now).
			Where("absolute_expires_at > ?", now).
			Order("last_active_at DESC, id DESC").
			Scan(&out).Error
	})
	return out, err
}

// RevokeSelfSession revokes one owned session idempotently.
func (s *SessionDirectoryStore) RevokeSelfSession(ctx context.Context, actor application.Principal, id uuid.UUID, clock func() time.Time) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockSelfActor(tx, actor, clock); err != nil {
			return err
		}
		now := clock().UTC()
		var row struct {
			ID        uuid.UUID
			RevokedAt *time.Time
		}
		read := tx.Table("identity.user_session").
			Select("id, revoked_at").
			Where("id = ? AND account_id = ?", id, actor.ID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&row)
		if read.Error != nil {
			return fmt.Errorf("read own device: %w", read.Error)
		}
		if read.RowsAffected != 1 {
			return application.ErrSessionInvalid
		}

		if err := revokeSessions(tx, actor.ID, &id, nil, now); err != nil {
			return err
		}
		return appendSelfEvent(tx, actor.ID, "session.revoked", now)
	})
}

// RevokeOtherSessions preserves the requesting session while revoking the others.
func (s *SessionDirectoryStore) RevokeOtherSessions(ctx context.Context, actor application.Principal, clock func() time.Time) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := lockSelfActor(tx, actor, clock); err != nil {
			return err
		}
		now := clock().UTC()
		if err := revokeSessions(tx, actor.ID, nil, &actor.SessionID, now); err != nil {
			return err
		}
		return appendSelfEvent(tx, actor.ID, "session.others_revoked", now)
	})
}
