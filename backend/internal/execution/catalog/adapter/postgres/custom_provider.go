package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// validateProviderLogo only permits the dedicated normalized upload, never avatars.
func validateProviderLogo(tx *gorm.DB, actor identityapp.Principal, id *uuid.UUID) error {
	if id == nil {
		return nil
	}
	var eligible struct{ ID uuid.UUID }
	result := tx.Table("media.media_asset").
		Select("id").
		Where(`id = ? AND personal_actor_id = ? AND personal_org_id = ? AND project_id IS NULL
			AND kind = 'image' AND origin = 'upload' AND status = 'ready' AND moderation_status = 'passed' AND NOT is_delete
			AND mime_type = 'image/png' AND codec = 'png' AND byte_size BETWEEN 1 AND 6291456
			AND width BETWEEN 1 AND 1024 AND height BETWEEN 1 AND 1024
			AND moderation_detail->'provider_logo'->>'method' = 'server_reencode_png'
			AND moderation_detail->'provider_logo'->>'version' = '1'`, id, actor.ID, actor.OrgID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&eligible)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return domain.ErrInvalidPreset
	}
	return nil
}

// CreateCustomProvider atomically saves an empty editing snapshot and receipt.
func (s *Store) CreateCustomProvider(ctx context.Context, actor identityapp.Principal, input application.CustomProviderInput) (application.PresetConnection, error) {
	return catalogRequest(ctx, s.db, s.actors, actor, "provider.custom.connect", uuid.Nil, input.RequestID, input, false, func(tx *gorm.DB) (application.PresetConnection, error) {
		if err := validateProviderLogo(tx, actor, input.LogoAssetID); err != nil {
			return application.PresetConnection{}, err
		}
		providerID, configID := uuid.New(), uuid.New()
		config := input.Config
		if err := tx.Create(&providerInsertRow{
			ID:               providerID,
			Key:              "custom-" + providerID.String(),
			Name:             input.Name,
			AdapterKey:       config.AdapterKey,
			Region:           string(config.Region),
			Status:           "disabled",
			ConcurrencyLimit: config.ConcurrencyLimit,
			RateLimitPerMin:  config.RateLimitPerMin,
			LogoAssetID:      input.LogoAssetID,
		}).Error; err != nil {
			return application.PresetConnection{}, err
		}
		payload, err := json.Marshal(config)
		if err != nil {
			return application.PresetConnection{}, err
		}
		hash := sha256.Sum256(payload)
		if err := tx.Create(&providerConfigVersionInsertRow{
			ID:          configID,
			ProviderID:  providerID,
			VersionNo:   1,
			Config:      platformdb.JSONB(payload),
			ContentHash: hex.EncodeToString(hash[:]),
		}).Error; err != nil {
			return application.PresetConnection{}, err
		}
		if err := tx.Table("catalog.provider").Where("id = ?", providerID).Update("current_config_version_id", configID).Error; err != nil {
			return application.PresetConnection{}, err
		}
		event, err := customProviderCreatedAudit(actor, providerID, input.RequestID)
		if err != nil {
			return application.PresetConnection{}, err
		}
		if err := tx.Create(&outboxInsertRow{
			ID:           event.ID,
			Topic:        event.Topic,
			PartitionKey: event.PartitionKey,
			Payload:      platformdb.JSONB(event.Payload),
		}).Error; err != nil {
			return application.PresetConnection{}, err
		}
		catalog := domain.ModelCandidateCatalog{Version: configID.String(), Models: []domain.ModelCandidatePreset{}}
		return application.PresetConnection{ProviderID: providerID, Config: application.ConnectionConfig{ID: configID, ProviderID: providerID, Version: 1, Config: config, ModelCatalog: &catalog}}, nil
	})
}

// SetProviderLogo changes only display metadata and retains immutable execution snapshots.
func (s *Store) SetProviderLogo(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.ProviderLogoInput) (application.CreatedProvider, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "provider.logo.set", id, input.RequestID, input, func(tx *gorm.DB) (application.CreatedProvider, error) {
		var current providerRow
		result := tx.Table("catalog.provider").
			Where("id = ? AND NOT is_delete", id).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&current)
		if result.Error != nil {
			return application.CreatedProvider{}, result.Error
		}
		if result.RowsAffected != 1 {
			return application.CreatedProvider{}, application.ErrProviderNotFound
		}
		if current.Revision != input.ExpectedRevision {
			return application.CreatedProvider{}, domain.ErrProviderRevisionConflict
		}
		if err := validateProviderLogo(tx, actor, input.LogoAssetID); err != nil {
			return application.CreatedProvider{}, err
		}
		result = tx.Table("catalog.provider").
			Where("id = ?", id).
			Updates(map[string]any{
				"logo_asset_id": input.LogoAssetID,
				"revision":      gorm.Expr("revision + 1"),
				"update_time":   gorm.Expr("now()"),
			})
		if result.Error != nil {
			return application.CreatedProvider{}, result.Error
		}
		var saved providerListRow
		if err := tx.Table("catalog.provider").
			Select("id AS provider_id, key, name, adapter_key, region, status AS provider_status, concurrency_limit, rate_limit_per_min, revision, create_time AS provider_create_time, update_time AS provider_update_time, logo_asset_id").
			Where("id = ?", id).
			Scan(&saved).Error; err != nil {
			return application.CreatedProvider{}, err
		}
		item, err := saved.item()
		return item.Provider, err
	})
}

type providerConfigVersionInsertRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	ProviderID      uuid.UUID        `gorm:"column:provider_id"`
	PresetVersionID *uuid.UUID       `gorm:"column:preset_version_id"`
	VersionNo       int              `gorm:"column:version_no"`
	Config          platformdb.JSONB `gorm:"column:config;type:jsonb"`
	ContentHash     string           `gorm:"column:content_hash"`
}

func (providerConfigVersionInsertRow) TableName() string { return "catalog.provider_config_version" }

// customProviderCreatedAudit names the created provider independently of the
// request receipt's intentionally empty target. Existing events remain immutable.
func customProviderCreatedAudit(actor identityapp.Principal, providerID, requestID uuid.UUID) (identityapp.OutboxEvent, error) {
	eventID := uuid.New()
	payload, err := json.Marshal(map[string]any{"event_id": eventID, "event_type": "glowloom.audit.recorded", "occurred_at": time.Now().UTC(), "org_id": actor.OrgID,
		"actor": map[string]any{"kind": "user", "id": actor.ID}, "aggregate": map[string]any{"type": "audit", "id": eventID},
		"data": map[string]any{"action": "provider.custom.connect", "object": map[string]any{"type": "provider", "id": providerID}, "request_id": requestID}})
	if err != nil {
		return identityapp.OutboxEvent{}, err
	}
	return identityapp.OutboxEvent{ID: eventID, Topic: "glowloom.audit.recorded", PartitionKey: actor.OrgID.String(), Payload: payload}, nil
}
