package postgres

import (
	"bytes"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// SessionByID is an unlocked candidate lookup or a session lock. Callers lock
// settings, account, session, then refresh records in that order and recheck binding.
func (t *authTx) SessionByID(id uuid.UUID, lock bool) (domain.AuthSession, error) {
	q := t.db.Table("identity.user_session").Where("id = ?", id)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	var session domain.AuthSession
	r := q.Scan(&session)
	if r.Error != nil {
		return session, fmt.Errorf("read session by id: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return session, application.ErrSessionInvalid
	}
	return session, nil
}

func (t *authTx) FindRefresh(digest []byte, lock bool) (domain.RefreshToken, error) {
	if len(digest) != 32 {
		return domain.RefreshToken{}, application.ErrSessionInvalid
	}
	q := t.db.Table("identity.session_refresh_token AS r").
		Joins("JOIN identity.user_session s ON s.id = r.session_id").
		Select("r.id, r.session_id, s.account_id, r.generation, r.token_digest AS digest, r.issued_at, r.consumed_at, r.revoked_at, r.rotation_request_id, r.replay_until, r.receipt_ciphertext").
		Where("r.token_digest = ?", digest)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r"}})
	}
	var token domain.RefreshToken
	r := q.Scan(&token)
	if r.Error != nil {
		return token, fmt.Errorf("read refresh digest: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return token, application.ErrSessionInvalid
	}
	return token, nil
}

func freshRefresh(token domain.RefreshToken) bool {
	return token.ID != uuid.Nil && token.SessionID != uuid.Nil && token.AccountID != uuid.Nil && token.Generation >= 0 && len(token.Digest) == 32 && !token.IssuedAt.IsZero() && token.ConsumedAt == nil && token.RevokedAt == nil && token.RotationRequestID == uuid.Nil && token.ReplayUntil == nil && len(token.ReceiptCiphertext) == 0
}

func (t *authTx) InsertRefresh(token domain.RefreshToken) error {
	if !freshRefresh(token) {
		return application.ErrSessionInvalid
	}
	var sess struct{ ID uuid.UUID }
	check := t.db.Table("identity.user_session").
		Select("id").
		Where("id = ? AND account_id = ? AND protocol_version = 2 AND refresh_generation = ? AND revoked_at IS NULL", token.SessionID, token.AccountID, token.Generation).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&sess)
	if check.Error != nil {
		return fmt.Errorf("insert refresh digest: %w", check.Error)
	}
	if check.RowsAffected != 1 {
		return application.ErrSessionInvalid
	}
	if err := t.db.Create(&sessionRefreshTokenRecord{
		ID:          token.ID,
		SessionID:   token.SessionID,
		Generation:  token.Generation,
		TokenDigest: token.Digest,
		IssuedAt:    token.IssuedAt,
	}).Error; err != nil {
		return fmt.Errorf("insert refresh digest: %w", err)
	}
	return nil
}

// RotateRefresh consumes exactly once and saves the child and receipt atomically,
// even if the enclosing caller catches the error. Receipt encryption/AAD belongs
// to the protector; this boundary validates its session/generation/operation binding.
func (t *authTx) RotateRefresh(old, next domain.RefreshToken, operation uuid.UUID, replayUntil time.Time, receipt []byte) error {
	if !freshRefresh(next) || old.ID == uuid.Nil || old.ConsumedAt != nil || old.RevokedAt != nil || old.SessionID != next.SessionID || old.AccountID != next.AccountID || old.Generation < 0 || next.Generation <= 0 || next.Generation-1 != old.Generation || old.ID == next.ID || len(old.Digest) != 32 || bytes.Equal(old.Digest, next.Digest) || operation == uuid.Nil || len(receipt) == 0 || next.IssuedAt.Before(old.IssuedAt) || !replayUntil.After(next.IssuedAt) || replayUntil.After(next.IssuedAt.Add(10*time.Second)) {
		return application.ErrSessionInvalid
	}
	return t.db.Transaction(func(db *gorm.DB) error {
		// Session before token; the application has already locked identity authority.
		r := db.Table("identity.user_session").
			Where("id = ? AND account_id = ? AND protocol_version = 2 AND refresh_generation = ? AND revoked_at IS NULL", old.SessionID, old.AccountID, old.Generation).
			Update("refresh_generation", next.Generation)
		if r.Error != nil {
			return fmt.Errorf("advance refresh generation: %w", r.Error)
		}
		if r.RowsAffected != 1 {
			return application.ErrSessionInvalid
		}
		r = db.Table("identity.session_refresh_token").
			Where("id = ? AND session_id = ? AND generation = ? AND token_digest = ? AND consumed_at IS NULL AND revoked_at IS NULL AND issued_at <= ?", old.ID, old.SessionID, old.Generation, old.Digest, next.IssuedAt).
			Updates(map[string]any{
				"consumed_at":         next.IssuedAt,
				"rotation_request_id": operation,
				"replay_until":        replayUntil,
				"receipt_ciphertext":  receipt,
			})
		if r.Error != nil {
			return fmt.Errorf("consume refresh digest: %w", r.Error)
		}
		if r.RowsAffected != 1 {
			return application.ErrSessionInvalid
		}
		return (&authTx{db: db}).InsertRefresh(next)
	})
}

func (t *authTx) RevokeRefreshChain(sid uuid.UUID, now time.Time) error {
	return t.db.Table("identity.session_refresh_token").
		Where("session_id = ?", sid).
		Updates(map[string]any{
			"revoked_at":         gorm.Expr("COALESCE(revoked_at, ?)", now),
			"receipt_ciphertext": nil,
			"replay_until":       nil,
		}).Error
}

func (t *authTx) AppendSessionSecurityEvent(actor, sid, operation uuid.UUID, action, reason string, now time.Time) error {
	if actor == uuid.Nil || sid == uuid.Nil || operation == uuid.Nil || action == "" {
		return application.ErrSessionInvalid
	}
	var sess struct{ AccountID uuid.UUID }
	r := t.db.Table("identity.user_session").Select("account_id").Where("id = ?", sid).Scan(&sess)
	if r.Error != nil {
		return fmt.Errorf("append session security event: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return application.ErrSessionInvalid
	}
	if err := t.db.Create(&securityEventRecord{
		ID:           uuid.New(),
		ActorID:      &actor,
		TargetUserID: &sess.AccountID,
		ScopeKind:    "self",
		Action:       action,
		Result:       "success",
		Reason:       reason,
		RequestID:    operation.String(),
		SafeDiff:     platformdb.MarshalJSONB(map[string]string{"session_id": sid.String()}, "{}"),
		CreatedAt:    now,
	}).Error; err != nil {
		return fmt.Errorf("append session security event: %w", err)
	}
	return nil
}

// CleanupExpiredRefresh bounds each pass; expired receipts are erased while
// digest history remains until the parent's immutable absolute deadline.
func (t *authTx) CleanupExpiredRefresh(now time.Time, limit int) (int, error) {
	if limit < 1 || limit > 1000 {
		return 0, application.ErrSessionInvalid
	}
	var candidates []struct {
		ID      uuid.UUID
		Expired bool
	}
	if err := t.db.Table("identity.session_refresh_token AS r").
		Joins("JOIN identity.user_session s ON s.id = r.session_id").
		Select("r.id, s.absolute_expires_at <= ? AS expired", now).
		Where("s.absolute_expires_at <= ? OR (r.receipt_ciphertext IS NOT NULL AND r.replay_until <= ?)", now, now).
		Order("r.id").
		Limit(limit).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r"}, Options: "SKIP LOCKED"}).
		Scan(&candidates).Error; err != nil {
		return 0, fmt.Errorf("cleanup refresh history: %w", err)
	}
	var expiredIDs, eraseIDs []uuid.UUID
	for _, c := range candidates {
		if c.Expired {
			expiredIDs = append(expiredIDs, c.ID)
		} else {
			eraseIDs = append(eraseIDs, c.ID)
		}
	}
	var total int64
	if len(expiredIDs) > 0 {
		res := t.db.Where("id IN ?", expiredIDs).Delete(&sessionRefreshTokenRecord{})
		if res.Error != nil {
			return 0, fmt.Errorf("cleanup refresh history: %w", res.Error)
		}
		total += res.RowsAffected
	}
	if len(eraseIDs) > 0 {
		res := t.db.Table("identity.session_refresh_token").
			Where("id IN ?", eraseIDs).
			Updates(map[string]any{"receipt_ciphertext": nil, "replay_until": nil})
		if res.Error != nil {
			return 0, fmt.Errorf("cleanup refresh history: %w", res.Error)
		}
		total += res.RowsAffected
	}
	return int(total), nil
}

// RefreshByGeneration reads one committed parent receipt after account/session locks.
func (t *authTx) RefreshByGeneration(sid uuid.UUID, generation int64, lock bool) (domain.RefreshToken, error) {
	q := t.db.Table("identity.session_refresh_token AS r").
		Joins("JOIN identity.user_session s ON s.id = r.session_id").
		Select("r.id, r.session_id, s.account_id, r.generation, r.token_digest AS digest, r.issued_at, r.consumed_at, r.revoked_at, r.rotation_request_id, r.replay_until, r.receipt_ciphertext").
		Where("r.session_id = ? AND r.generation = ?", sid, generation)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r"}})
	}
	var token domain.RefreshToken
	r := q.Scan(&token)
	if r.Error != nil {
		return token, fmt.Errorf("read refresh generation: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return token, application.ErrSessionInvalid
	}
	return token, nil
}
