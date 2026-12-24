package postgres

import (
	"context"
	"fmt"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// FindCredentialForAdmin returns only safe metadata of the current credential.
func (s *Store) FindCredentialForAdmin(ctx context.Context, actor identityapp.Principal, providerID, credentialID uuid.UUID) (application.CredentialToDisable, error) {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil ||
		providerID == uuid.Nil || credentialID == uuid.Nil {
		return application.CredentialToDisable{}, application.ErrInvalidDisableCredential
	}
	var target application.CredentialToDisable
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var provider int
		result := tx.Table("catalog.provider").
			Select("1").
			Where("id = ? AND NOT is_delete", providerID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&provider)
		if result.Error != nil {
			return fmt.Errorf("read provider for credential disable: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrProviderNotFound
		}
		result = tx.Table("catalog.provider_credential AS c").
			Select("c.id, c.provider_id, c.last4").
			Where("c.id = ? AND c.provider_id = ? AND NOT c.is_delete", credentialID, providerID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&target)
		if result.Error != nil {
			return fmt.Errorf("read current credential metadata: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrCredentialNotFound
		}
		return nil
	})
	if err != nil {
		return application.CredentialToDisable{}, fmt.Errorf("find credential for administrator: %w", err)
	}
	return target, nil
}

// DisableCredentialWithEvents rechecks current access and target state, then
// commits the disable and its change/audit events as one transaction.
func (s *Store) disableCredentialWithEventsOnce(ctx context.Context, actor identityapp.Principal, target application.CredentialToDisable, events []identityapp.OutboxEvent) (application.SavedCredential, error) {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil ||
		target.ID == uuid.Nil || target.ProviderID == uuid.Nil ||
		!utf8.ValidString(target.Last4) || utf8.RuneCountInString(target.Last4) != 4 ||
		!validCredentialLifecycleEvents(actor.ID, actor.OrgID, target.ID, target.ProviderID,
			target.Last4, "disabled", "credential.disabled", events) {
		return application.SavedCredential{}, application.ErrInvalidDisableCredential
	}
	var saved application.SavedCredential
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var provider int
		result := tx.Table("catalog.provider").
			Select("1").
			Where("id = ? AND NOT is_delete", target.ProviderID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&provider)
		if result.Error != nil {
			return fmt.Errorf("lock provider for credential disable: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrProviderNotFound
		}
		var last4 string
		result = tx.Table("catalog.provider_credential").
			Select("last4").
			Where("id = ? AND provider_id = ? AND status IN ? AND NOT is_delete", target.ID, target.ProviderID, []string{"active", "draining", "disabled"}).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&last4)
		if result.Error != nil {
			return fmt.Errorf("lock current credential for disable: %w", result.Error)
		}
		if result.RowsAffected != 1 || last4 != target.Last4 {
			return ErrCredentialNotFound
		}
		result = tx.Table("catalog.provider_credential").
			Where("id = ? AND provider_id = ? AND status IN ? AND NOT is_delete", target.ID, target.ProviderID, []string{"active", "draining", "disabled"}).
			Updates(map[string]any{
				"status":      "disabled",
				"update_time": gorm.Expr("now()"),
			})
		if result.Error != nil {
			return fmt.Errorf("disable current credential: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrCredentialNotFound
		}
		for _, event := range events {
			result = tx.Create(&outboxInsertRow{
				ID:           event.ID,
				Topic:        event.Topic,
				PartitionKey: event.PartitionKey,
				Payload:      platformdb.JSONB(event.Payload),
			})
			if result.Error != nil {
				return fmt.Errorf("insert credential disable event %s: %w", event.Topic, result.Error)
			}
			if result.RowsAffected != 1 {
				return fmt.Errorf("insert credential disable event %s: inserted %d rows", event.Topic, result.RowsAffected)
			}
		}
		var row credentialRow
		result = tx.Table("catalog.provider_credential").
			Select("id, provider_id, label, last4, status, last_tested_at, last_test_result, create_time, update_time").
			Where("id = ? AND NOT is_delete", target.ID).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("read disabled credential summary: %w", result.Error)
		}
		if result.RowsAffected != 1 || row.Status != string(domain.CredentialDisabled) {
			return domain.ErrInvalidCredential
		}
		saved = application.SavedCredential{
			ID: row.ID, ProviderID: row.ProviderID, Label: row.Label,
			Last4: row.Last4, Status: domain.CredentialDisabled,
			CreateTime: row.CreateTime, UpdateTime: row.UpdateTime,
		}
		if row.LastTestResult != nil {
			value := domain.TestResult(*row.LastTestResult)
			saved.LastTestResult = &value
		}
		return nil
	})
	if err != nil {
		return application.SavedCredential{}, fmt.Errorf("disable credential transaction: %w", err)
	}
	return saved, nil
}

var _ application.DisableCredentialStore = (*Store)(nil)
