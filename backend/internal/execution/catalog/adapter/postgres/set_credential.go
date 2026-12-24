package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// FindProviderForAdmin checks current account rights before exposing provider settings.
func (s *Store) FindProviderForAdmin(ctx context.Context, actor identityapp.Principal, providerID uuid.UUID) (domain.Provider, error) {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || providerID == uuid.Nil {
		return domain.Provider{}, identityapp.ErrForbidden
	}
	var provider domain.Provider
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var err error
		provider, err = NewStore(tx).FindProvider(ctx, providerID)
		return err
	})
	if err != nil {
		return domain.Provider{}, fmt.Errorf("read provider as administrator: %w", err)
	}
	return provider, nil
}

// ReplaceWithEvents rechecks administrator rights and saves a sealed credential
// together with its cache-invalidation and audit events in one transaction.
func (s *Store) ReplaceWithEvents(ctx context.Context, actor identityapp.Principal, credential domain.Credential, events []identityapp.OutboxEvent) (domain.Credential, error) {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil ||
		len(credential.RequestFingerprint) != 64 || credential.Validate() != nil || credential.Status != domain.CredentialActive ||
		credential.LastTestResult != "" || !validCredentialEvents(actor.ID, actor.OrgID, credential, events) {
		return domain.Credential{}, domain.ErrInvalidCredential
	}
	var saved domain.Credential
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var event credentialAuditEvent
		if !decodeCredentialEvent(events[1].Payload, &event) {
			return domain.ErrInvalidCredential
		}
		requestID := event.Data.RequestID
		if err := advisoryXactLock(tx, actor.ID.String()+"/credential.set/"+credential.ProviderID.String()+"/"+requestID); err != nil {
			return err
		}
		var receipt struct {
			Fingerprint string
			Result      platformdb.JSONB
		}
		r := tx.Table("catalog.config_request").
			Select("fingerprint, result").
			Where("actor_id = ? AND action = ? AND target_id = ? AND request_id = ?::uuid", actor.ID, "credential.set", credential.ProviderID, requestID).
			Scan(&receipt)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if receipt.Fingerprint != credential.RequestFingerprint {
				return application.ErrPresetConflict
			}
			var existing application.SavedCredential
			if json.Unmarshal(receipt.Result, &existing) != nil {
				return domain.ErrInvalidCredential
			}
			saved = domain.Credential{ID: existing.ID, ProviderID: existing.ProviderID, Label: existing.Label, Last4: existing.Last4, Status: existing.Status, CreateTime: existing.CreateTime, UpdateTime: existing.UpdateTime}
			return nil
		}
		if err := replaceCredentialInTx(tx, credential); err != nil {
			return err
		}
		for _, event := range events {
			result := tx.Create(&outboxInsertRow{
				ID:           event.ID,
				Topic:        event.Topic,
				PartitionKey: event.PartitionKey,
				Payload:      platformdb.JSONB(event.Payload),
			})
			if result.Error != nil {
				return fmt.Errorf("insert credential outbox event %s: %w", event.Topic, result.Error)
			}
			if result.RowsAffected != 1 {
				return fmt.Errorf("insert credential outbox event %s: inserted %d rows", event.Topic, result.RowsAffected)
			}
		}
		var row credentialRow
		result := tx.Table("catalog.provider_credential").
			Select("id, provider_id, label, ciphertext, key_id, last4, status, last_tested_at, last_test_result, create_time, update_time").
			Where("id = ? AND NOT is_delete", credential.ID).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("read saved credential: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return domain.ErrInvalidCredential
		}
		saved = row.credential()
		receiptBody, err := json.Marshal(application.SavedCredential{ID: saved.ID, ProviderID: saved.ProviderID, Label: saved.Label, Last4: saved.Last4, Status: saved.Status, CreateTime: saved.CreateTime, UpdateTime: saved.UpdateTime})
		if err != nil {
			return err
		}
		reqUUID, err := uuid.Parse(requestID)
		if err != nil {
			return domain.ErrInvalidCredential
		}
		return tx.Create(&configRequestInsertRow{
			ActorID:     actor.ID,
			Action:      "credential.set",
			TargetID:    credential.ProviderID,
			RequestID:   reqUUID,
			Fingerprint: credential.RequestFingerprint,
			Result:      platformdb.JSONB(receiptBody),
		}).Error
	})
	if err != nil {
		return domain.Credential{}, fmt.Errorf("replace credential transaction: %w", err)
	}
	return saved, nil
}

func (s *Store) requireWorkerPlatform(tx *gorm.DB, request application.CredentialTestRequest) error {
	if s.actors == nil || s.actors(tx) == nil {
		return identityapp.ErrForbidden
	}
	if err := s.actors(tx).CheckActive(tx.Statement.Context, request.ActorID); err != nil {
		return err
	}
	var present int
	r := tx.Table(`identity."user" AS u`).
		Select("1").
		Joins("JOIN infra.idempotency_record AS r ON r.actor_id = u.id").
		Where(`u.id = ? AND u.platform_role = 'platform_admin' AND r.idem_key = ? AND r.status_code = 202
			AND r.response_body->>'test_id' = ? AND r.response_body->>'provider_id' = ? AND r.response_body->>'credential_id' = ?
			AND r.response_body->>'platform_epoch' = u.platform_epoch::text AND NOT r.is_delete`,
			request.ActorID, request.RequestID, request.TestID.String(), request.ProviderID.String(), request.CredentialID.String()).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "u, r", Raw: true}}).
		Scan(&present)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return identityapp.ErrForbidden
	}
	return nil
}

type configRequestInsertRow struct {
	ActorID     uuid.UUID        `gorm:"column:actor_id"`
	Action      string           `gorm:"column:action"`
	TargetID    uuid.UUID        `gorm:"column:target_id"`
	RequestID   uuid.UUID        `gorm:"column:request_id"`
	Fingerprint string           `gorm:"column:fingerprint"`
	Result      platformdb.JSONB `gorm:"column:result;type:jsonb"`
}

func (configRequestInsertRow) TableName() string { return "catalog.config_request" }

type credentialChangedEvent struct {
	EventID    uuid.UUID `json:"event_id"`
	EventType  string    `json:"event_type"`
	OccurredAt time.Time `json:"occurred_at"`
	OrgID      uuid.UUID `json:"org_id"`
	Actor      struct {
		Kind string    `json:"kind"`
		ID   uuid.UUID `json:"id"`
	} `json:"actor"`
	Aggregate struct {
		Type string    `json:"type"`
		ID   uuid.UUID `json:"id"`
	} `json:"aggregate"`
	Data struct {
		Change     string    `json:"change"`
		ProviderID uuid.UUID `json:"provider_id"`
	} `json:"data"`
}

type credentialAuditEvent struct {
	EventID    uuid.UUID `json:"event_id"`
	EventType  string    `json:"event_type"`
	OccurredAt time.Time `json:"occurred_at"`
	OrgID      uuid.UUID `json:"org_id"`
	Actor      struct {
		Kind string    `json:"kind"`
		ID   uuid.UUID `json:"id"`
	} `json:"actor"`
	Aggregate struct {
		Type string    `json:"type"`
		ID   uuid.UUID `json:"id"`
	} `json:"aggregate"`
	Data struct {
		Action string `json:"action"`
		Object struct {
			Type string    `json:"type"`
			ID   uuid.UUID `json:"id"`
		} `json:"object"`
		After struct {
			Last4 string `json:"last4"`
		} `json:"after"`
		RequestID string `json:"request_id"`
	} `json:"data"`
}

func validCredentialEvents(actorID, orgID uuid.UUID, credential domain.Credential, events []identityapp.OutboxEvent) bool {
	return validCredentialLifecycleEvents(actorID, orgID, credential.ID, credential.ProviderID,
		credential.Last4, "set", "credential.set", events)
}

func validCredentialLifecycleEvents(actorID, orgID, credentialID, providerID uuid.UUID, last4, change, action string, events []identityapp.OutboxEvent) bool {
	if len(events) != 2 || events[0].ID == uuid.Nil || events[1].ID == uuid.Nil || events[0].ID == events[1].ID ||
		events[0].Topic != "glowloom.catalog.credential_changed" || events[1].Topic != "glowloom.audit.recorded" {
		return false
	}
	for _, event := range events {
		if event.PartitionKey != orgID.String() || len(event.Payload) == 0 || len(event.Payload) > 32*1024 {
			return false
		}
	}
	var changed credentialChangedEvent
	if !decodeCredentialEvent(events[0].Payload, &changed) || changed.EventID != events[0].ID ||
		changed.EventType != events[0].Topic || changed.OccurredAt.IsZero() || changed.OrgID != orgID ||
		changed.Actor.Kind != "user" || changed.Actor.ID != actorID ||
		changed.Aggregate.Type != "provider_credential" || changed.Aggregate.ID != credentialID ||
		changed.Data.Change != change || changed.Data.ProviderID != providerID {
		return false
	}
	var audit credentialAuditEvent
	if !decodeCredentialEvent(events[1].Payload, &audit) {
		return false
	}
	requestID, err := uuid.Parse(audit.Data.RequestID)
	return err == nil && requestID.String() == audit.Data.RequestID && audit.EventID == events[1].ID &&
		audit.EventType == events[1].Topic && audit.OccurredAt.Equal(changed.OccurredAt) && audit.OrgID == orgID &&
		audit.Actor.Kind == "user" && audit.Actor.ID == actorID &&
		audit.Aggregate.Type == "audit" && audit.Aggregate.ID == audit.EventID &&
		audit.Data.Action == action && audit.Data.Object.Type == "provider_credential" &&
		audit.Data.Object.ID == credentialID && audit.Data.After.Last4 == last4
}

func decodeCredentialEvent[T any](payload json.RawMessage, target *T) bool {
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return false
	}
	var trailing any
	return decoder.Decode(&trailing) == io.EOF
}

var _ application.SetCredentialStore = (*Store)(nil)
