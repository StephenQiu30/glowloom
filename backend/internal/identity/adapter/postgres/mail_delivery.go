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

// MailStore uses the existing database; it does not create a background service.
type MailStore struct {
	db          *gorm.DB
	operationID *uuid.UUID
}

// NewMailStore constructs MailStore with explicit caller-supplied dependencies.
func NewMailStore(db *gorm.DB) *MailStore { return &MailStore{db: db} }

// NewOperationMailStore bounds an operator retry to one explicitly selected flow.
func NewOperationMailStore(db *gorm.DB, operationID uuid.UUID) *MailStore {
	return &MailStore{db: db, operationID: &operationID}
}

// Claim leases eligible jobs and expires unusable proof messages.
func (s *MailStore) Claim(ctx context.Context, limit int, now time.Time) ([]application.MailJob, error) {
	var jobs []application.MailJob
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Superseded/consumed proofs must not remain queued after a resend or
		// completion. An already submitted message cannot be recalled; the proof
		// itself is independently checked when redeemed.
		expiredValues := map[string]any{
			"status":            "expired",
			"encrypted_payload": nil,
			"key_id":            nil,
			"lease_until":       nil,
			"updated_at":        now,
		}
		if err := tx.Table("identity.mail_delivery AS m").
			Where("(m.status = ? OR (m.status = ? AND m.lease_until <= ?))", "pending", "leased", now).
			Where("EXISTS (SELECT 1 FROM identity.auth_challenge c WHERE m.challenge_id = c.id AND (c.revoked_at IS NOT NULL OR c.consumed_at IS NOT NULL OR c.expires_at <= ? OR (c.invitation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM identity.invitation i WHERE i.id = c.invitation_id AND i.revision = c.invitation_revision AND i.status = 'pending' AND i.expires_at > ?))))", now, now).
			Updates(expiredValues).Error; err != nil {
			return err
		}
		if err := tx.Table("identity.mail_delivery AS m").
			Where("(m.status = ? OR (m.status = ? AND m.lease_until <= ?))", "pending", "leased", now).
			Where("EXISTS (SELECT 1 FROM identity.invitation i WHERE m.invitation_id = i.id AND (i.status <> 'pending' OR i.revision <> m.invitation_revision OR i.expires_at <= ?))", now).
			Updates(expiredValues).Error; err != nil {
			return err
		}
		// Cleanup and claim use separate READ COMMITTED snapshots. Recheck proof
		// validity in the claim statement so an intervening resend/revoke cannot
		// lease an obsolete message. Generic expired jobs still reach the executor
		// to clear their terminal secrets.
		q := tx.Table("identity.mail_delivery AS m").
			Select("m.event_id").
			Where("((m.status = ? AND m.next_attempt_at <= ?) OR (m.status = ? AND m.lease_until <= ?))", "pending", now, "leased", now).
			Where("(m.invitation_id IS NULL OR EXISTS (SELECT 1 FROM identity.invitation i WHERE i.id = m.invitation_id AND i.revision = m.invitation_revision AND i.status = 'pending' AND i.expires_at > ?))", now).
			Where("(m.challenge_id IS NULL OR EXISTS (SELECT 1 FROM identity.auth_challenge c WHERE c.id = m.challenge_id AND c.revoked_at IS NULL AND c.consumed_at IS NULL AND c.expires_at > ? AND (c.invitation_id IS NULL OR EXISTS (SELECT 1 FROM identity.invitation i WHERE i.id = c.invitation_id AND i.revision = c.invitation_revision AND i.status = 'pending' AND i.expires_at > ?))))", now, now)
		if s.operationID != nil {
			q = q.Where("m.challenge_id IN (?)", tx.Table("identity.auth_challenge").Select("id").Where("operation_id = ?", *s.operationID))
		}
		var dueIDs []uuid.UUID
		if err := q.Order("m.next_attempt_at, m.event_id").
			Limit(limit).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "m"}, Options: "SKIP LOCKED"}).
			Scan(&dueIDs).Error; err != nil {
			return err
		}
		if len(dueIDs) == 0 {
			return nil
		}
		if err := tx.Table("identity.mail_delivery").
			Where("event_id IN ?", dueIDs).
			Updates(map[string]any{
				"status":        "leased",
				"attempt_count": gorm.Expr("attempt_count + 1"),
				"lease_until":   now.Add(2 * time.Minute),
				"updated_at":    now,
			}).Error; err != nil {
			return err
		}
		return tx.Table("identity.mail_delivery").
			Select("event_id, template, recipient, key_id, encrypted_payload, expires_at, lease_until, attempt_count").
			Where("event_id IN ?", dueIDs).
			Order("next_attempt_at, event_id").
			Scan(&jobs).Error
	})
	if err != nil {
		return nil, fmt.Errorf("claim identity mail: %w", err)
	}
	return jobs, nil
}

// Complete updates only the claimed attempt and clears terminal secret payloads.
func (s *MailStore) Complete(ctx context.Context, job application.MailJob, result application.MailCompletion) error {
	if result.Status != "pending" && result.Status != "submitted" && result.Status != "failed" && result.Status != "expired" {
		return fmt.Errorf("invalid mail completion state")
	}
	values := map[string]any{
		"status":              result.Status,
		"provider_message_id": nullableString(result.ProviderMessageID),
		"error_category":      nullableString(result.ErrorCategory),
		"next_attempt_at":     result.NextAttemptAt,
		"updated_at":          result.CompletedAt,
		"lease_until":         nil,
	}
	if result.Status != "pending" {
		values["encrypted_payload"] = nil
		values["key_id"] = nil
	}
	r := s.db.WithContext(ctx).Table("identity.mail_delivery").
		Where("event_id = ? AND status = ? AND attempt_count = ? AND lease_until = ?", job.EventID, "leased", job.AttemptCount, job.LeaseUntil).
		Updates(values)
	if r.Error != nil {
		return fmt.Errorf("complete identity mail: %w", r.Error)
	}
	// A late completion cannot overwrite a newer lease or terminal result.
	return nil
}
