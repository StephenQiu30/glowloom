// Package postgres persists prompt customizations in the canonical workspace database.
package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

var errUnavailable = errors.New("prompt preference storage unavailable")

// Store keeps private preferences behind an explicitly injected database handle.
type Store struct {
	db     *gorm.DB
	actors func(*gorm.DB) application.ActorAccess
}

// NewStore injects the canonical PostgreSQL database.
func NewStore(db *gorm.DB) *Store { return &Store{db: db} }

type promptCustomizationRow struct {
	ID             uuid.UUID   `gorm:"column:id"`
	OrgID          uuid.UUID   `gorm:"column:org_id"`
	OwnerID        uuid.UUID   `gorm:"column:owner_id"`
	Operation      string      `gorm:"column:operation"`
	Mode           domain.Mode `gorm:"column:mode"`
	Content        string      `gorm:"column:content"`
	BaseTemplateID uuid.UUID   `gorm:"column:base_template_id"`
	Revision       int64       `gorm:"column:revision"`
	UpdateTime     time.Time   `gorm:"column:update_time;<-:false"`
}

func (promptCustomizationRow) TableName() string { return "workspace.prompt_customization" }

type promptOutboxRow struct {
	ID           uuid.UUID        `gorm:"column:id"`
	Topic        string           `gorm:"column:topic"`
	PartitionKey string           `gorm:"column:partition_key"`
	Payload      platformdb.JSONB `gorm:"column:payload"`
}

func (promptOutboxRow) TableName() string { return "infra.outbox" }

// advisoryLockPromptPreference acquires a PostgreSQL transaction-scoped advisory lock, which GORM has no query builder for.
func advisoryLockPromptPreference(tx *gorm.DB, namespace int32, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(?,hashtext(?))`, namespace, key).Error
}

// ReadCustomizations obtains only the currently authorized workspace actor's data.
func (s *Store) ReadCustomizations(ctx context.Context, actor application.Actor) ([]domain.Customization, error) {
	if s == nil || s.db == nil {
		return nil, errUnavailable
	}
	customizations := []domain.Customization{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireCurrentActor(tx, actor); err != nil {
			return err
		}
		return tx.Table("workspace.prompt_customization").
			Select("id, operation, mode, content, base_template_id, revision, update_time").
			Where("owner_id = ?", actor.ID).
			Order("operation").
			Scan(&customizations).Error
	})
	if err != nil {
		return nil, fmt.Errorf("read prompt preferences transaction: %w", err)
	}
	return customizations, nil
}

// SaveCustomization rechecks current rights and serializes both first and subsequent writes.
func (s *Store) SaveCustomization(ctx context.Context, actor application.Actor, input application.SaveInput, desired domain.Customization, event application.PreferenceAudit) (domain.Customization, error) {
	if s == nil || s.db == nil {
		return domain.Customization{}, errUnavailable
	}
	if desired.Validate() != nil || desired.Revision != input.ExpectedRevision+1 || input.IdempotencyKey == uuid.Nil ||
		event.ID == uuid.Nil || len(event.Payload) == 0 {
		return domain.Customization{}, domain.ErrInvalidCustomization
	}
	body, err := json.Marshal(struct {
		Contract  string
		OrgID     uuid.UUID
		Operation string
		Mode      domain.Mode
		Content   string
		Baseline  uuid.UUID
		Revision  int64
	}{"workspace.prompt-customization.v1", actor.OrgID, input.Operation, input.Mode, input.Content, input.BaseTemplateID, input.ExpectedRevision})
	if err != nil {
		return domain.Customization{}, fmt.Errorf("encode prompt fingerprint: %w", err)
	}
	hash := sha256.Sum256(body)
	fingerprint := hex.EncodeToString(hash[:])
	var saved domain.Customization
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireCurrentActor(tx, actor); err != nil {
			return err
		}
		if err := advisoryLockPromptPreference(tx, 69360, actor.ID.String()+":"+input.IdempotencyKey.String()); err != nil {
			return fmt.Errorf("lock prompt request: %w", err)
		}
		found, err := replayPreference(tx, actor.ID, input.IdempotencyKey, fingerprint, &saved)
		if err != nil || found {
			return err
		}
		if err := advisoryLockPromptPreference(tx, 69361, actor.OrgID.String()+"/"+actor.ID.String()+"/"+input.Operation); err != nil {
			return fmt.Errorf("lock personal prompt operation: %w", err)
		}
		var current struct {
			ID       uuid.UUID
			Revision int64
		}
		read := tx.Table("workspace.prompt_customization").
			Select("id, revision").
			Where("org_id = ? AND owner_id = ? AND operation = ?", actor.OrgID, actor.ID, input.Operation).
			Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate}).
			Scan(&current)
		if read.Error != nil {
			return fmt.Errorf("read guarded prompt preference: %w", read.Error)
		}
		if current.Revision != input.ExpectedRevision || (read.RowsAffected == 1 && current.ID != desired.ID) {
			return application.ErrRevisionConflict
		}
		row := promptCustomizationRow{
			ID:             desired.ID,
			OrgID:          actor.OrgID,
			OwnerID:        actor.ID,
			Operation:      desired.Operation,
			Mode:           desired.Mode,
			Content:        desired.Content,
			BaseTemplateID: desired.BaseTemplateID,
			Revision:       desired.Revision,
		}
		result := tx.Clauses(
			clause.OnConflict{
				Columns: []clause.Column{{Name: "org_id"}, {Name: "owner_id"}, {Name: "operation"}},
				DoUpdates: clause.Assignments(map[string]any{
					"mode":             gorm.Expr("excluded.mode"),
					"content":          gorm.Expr("excluded.content"),
					"base_template_id": gorm.Expr("excluded.base_template_id"),
					"revision":         gorm.Expr("excluded.revision"),
					"update_time":      gorm.Expr("statement_timestamp()"),
				}),
				Where: clause.Where{Exprs: []clause.Expression{
					clause.Expr{SQL: "workspace.prompt_customization.revision = ?", Vars: []any{input.ExpectedRevision}},
				}},
			},
			clause.Returning{Columns: []clause.Column{
				{Name: "id"}, {Name: "operation"}, {Name: "mode"}, {Name: "content"},
				{Name: "base_template_id"}, {Name: "revision"}, {Name: "update_time"},
			}},
		).Create(&row)
		if result.Error != nil {
			return fmt.Errorf("write prompt preference: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return application.ErrRevisionConflict
		}
		saved = domain.Customization{
			ID:             row.ID,
			Operation:      row.Operation,
			Mode:           row.Mode,
			Content:        row.Content,
			BaseTemplateID: row.BaseTemplateID,
			Revision:       row.Revision,
			UpdateTime:     row.UpdateTime,
		}
		if err := tx.Create(&promptOutboxRow{
			ID:           event.ID,
			Topic:        "glowloom.audit.recorded",
			PartitionKey: actor.OrgID.String(),
			Payload:      platformdb.JSONB(event.Payload),
		}).Error; err != nil {
			return fmt.Errorf("record prompt preference audit: %w", err)
		}
		return recordPreference(tx, actor.ID, input.IdempotencyKey, fingerprint, saved)
	})
	if err != nil {
		return domain.Customization{}, fmt.Errorf("save prompt preference transaction: %w", err)
	}
	return saved, nil
}

// NewScopedStore injects exact-session authorization for self-account preferences.
func NewScopedStore(db *gorm.DB, actors func(*gorm.DB) application.ActorAccess) *Store {
	return &Store{db: db, actors: actors}
}
func (s *Store) requireCurrentActor(tx *gorm.DB, actor application.Actor) error {
	if s.actors == nil || s.actors(tx) == nil {
		return application.ErrForbidden
	}
	return s.actors(tx).CheckSession(tx.Statement.Context, actor, time.Now)
}

func replayPreference(tx *gorm.DB, actor, key uuid.UUID, fingerprint string, saved *domain.Customization) (bool, error) {
	var row struct {
		RequestHash  string
		StatusCode   int
		ResponseBody platformdb.JSONB
	}
	result := tx.Table("infra.idempotency_record").
		Select("request_hash, status_code, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete AND expires_at > statement_timestamp()", actor, key.String()).
		Scan(&row)
	if result.Error != nil {
		return false, fmt.Errorf("read prompt preference receipt: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return false, nil
	}
	if row.RequestHash != fingerprint || row.StatusCode != 200 {
		return false, application.ErrIdempotencyConflict
	}
	if err := json.Unmarshal(row.ResponseBody, saved); err != nil || saved.Validate() != nil {
		return false, domain.ErrInvalidCustomization
	}
	return true, nil
}

func recordPreference(tx *gorm.DB, actor, key uuid.UUID, fingerprint string, saved domain.Customization) error {
	body, err := json.Marshal(saved)
	if err != nil {
		return fmt.Errorf("encode prompt preference receipt: %w", err)
	}
	result := tx.Table("infra.idempotency_record").
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "service_owner"}, {Name: "actor_id"}, {Name: "idem_key"}},
			DoUpdates: clause.Assignments(map[string]any{
				"request_hash":  gorm.Expr("excluded.request_hash"),
				"status_code":   gorm.Expr("excluded.status_code"),
				"response_body": gorm.Expr("excluded.response_body"),
				"expires_at":    gorm.Expr("excluded.expires_at"),
				"is_delete":     false,
				"update_time":   gorm.Expr("statement_timestamp()"),
			}),
			Where: clause.Where{Exprs: []clause.Expression{
				clause.Expr{SQL: "infra.idempotency_record.expires_at <= statement_timestamp() OR infra.idempotency_record.is_delete"},
			}},
		}).
		Create(map[string]any{
			"id":            uuid.New(),
			"actor_id":      actor,
			"idem_key":      key.String(),
			"request_hash":  fingerprint,
			"status_code":   200,
			"response_body": platformdb.JSONB(body),
			"expires_at":    gorm.Expr("statement_timestamp() + interval '24 hours'"),
		})
	if result.Error != nil {
		return fmt.Errorf("record prompt preference receipt: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.ErrIdempotencyConflict
	}
	return nil
}
