package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func readConnectionConfig(tx *gorm.DB, id uuid.UUID) (application.ConnectionConfig, int64, error) {
	var row struct {
		ID, ProviderID, PresetVersionID uuid.UUID
		Version                         int
		Revision                        int64
		Config                          platformdb.JSONB
	}
	r := tx.Table("catalog.provider AS p").
		Select("c.id, c.provider_id, c.preset_version_id, c.version_no AS version, c.config, p.revision").
		Joins("JOIN catalog.provider_config_version AS c ON c.id = p.current_config_version_id").
		Where("p.id = ? AND NOT p.is_delete", id).
		Scan(&row)
	if r.Error != nil {
		return application.ConnectionConfig{}, 0, r.Error
	}
	if r.RowsAffected != 1 {
		return application.ConnectionConfig{}, 0, application.ErrProviderNotFound
	}
	var config domain.ProviderConfig
	if err := json.Unmarshal(row.Config, &config); err != nil {
		return application.ConnectionConfig{}, 0, err
	}
	return application.ConnectionConfig{ID: row.ID, ProviderID: row.ProviderID, PresetVersionID: row.PresetVersionID, Version: row.Version, Config: config}, row.Revision, nil
}

// ReadConnectionConfig rechecks the live administrator before exposing settings.
func (s *Store) ReadConnectionConfig(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (application.ConnectionConfig, error) {
	var config application.ConnectionConfig
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		var err error
		config, _, err = readConnectionConfig(tx, id)
		if err != nil {
			return err
		}
		document, err := connectionPresetDocument(tx, config)
		if err != nil {
			return err
		}
		catalog, err := readModelCatalog(tx, config.PresetVersionID, document)
		if err != nil {
			return err
		}
		if config.PresetVersionID == uuid.Nil {
			catalog.Version = config.ID.String()
		}
		config.ModelCatalog = &catalog
		return tx.Table("catalog.model_profile AS m").
			Select("m.id, m.capability, COALESCE(v.provider_model_id, m.candidate_snapshot->'model'->>'provider_model_id') AS provider_model_id").
			Joins("LEFT JOIN catalog.model_profile_version AS v ON v.id = m.current_version_id AND NOT v.is_delete").
			Where("m.provider_id = ? AND NOT m.is_delete", id).
			Order("m.create_time, m.id").
			Scan(&config.ConfiguredModels).Error
	})
	return config, err
}

func previewConfigUpgrade(tx *gorm.DB, id uuid.UUID, input application.ConfigUpgradeInput) (application.ConfigUpgradePreview, error) {
	current, revision, err := readConnectionConfig(tx, id)
	if err != nil {
		return application.ConfigUpgradePreview{}, err
	}
	if current.ID != input.ExpectedConfigID || revision != input.ExpectedRevision {
		return application.ConfigUpgradePreview{}, application.ErrPresetConflict
	}
	var row struct{ Old, Next platformdb.JSONB }
	r := tx.Table("catalog.provider_preset_version AS old").
		Select("old.payload AS old, next.payload AS next").
		Joins("JOIN catalog.provider_preset_version AS next ON next.preset_id = old.preset_id").
		Joins("JOIN catalog.provider_preset AS p ON p.id = next.preset_id").
		Where("old.id = ? AND next.id = ? AND NOT p.archived AND NOT p.emergency_disabled", current.PresetVersionID, input.PresetVersionID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}}).
		Scan(&row)
	if r.Error != nil {
		return application.ConfigUpgradePreview{}, r.Error
	}
	if r.RowsAffected != 1 {
		return application.ConfigUpgradePreview{}, application.ErrPresetUnavailable
	}
	var old, next domain.PresetDocument
	if err := json.Unmarshal(row.Old, &old); err != nil {
		return application.ConfigUpgradePreview{}, err
	}
	if err := json.Unmarshal(row.Next, &next); err != nil {
		return application.ConfigUpgradePreview{}, err
	}
	merged, conflicts := domain.MergePreset(old.Config, next.Config, current.Config)
	preview := application.ConfigUpgradePreview{Current: current, Proposed: merged, Conflicts: conflicts, Revision: revision}
	preview.Hash = application.ConfigPreviewHash(preview, input.PresetVersionID)
	return preview, nil
}

// PreviewConfigUpgrade calculates a conflict report without changing execution.
func (s *Store) PreviewConfigUpgrade(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.ConfigUpgradeInput) (application.ConfigUpgradePreview, error) {
	var preview application.ConfigUpgradePreview
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		var err error
		preview, err = previewConfigUpgrade(tx, id, input)
		return err
	})
	return preview, err
}

// ApplyConfigUpgrade preserves old snapshots, credentials and release bindings.
func (s *Store) ApplyConfigUpgrade(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.ApplyConfigInput) (application.ConnectionConfig, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "config.upgrade", id, input.RequestID, input, func(tx *gorm.DB) (application.ConnectionConfig, error) {
		// Lock the preset first, then provider, consistently with dispatch admission.
		var locked int
		if err := tx.Table("catalog.provider_preset AS p").
			Select("1").
			Joins("JOIN catalog.provider_preset_version AS v ON v.preset_id = p.id").
			Where("v.id = ?", input.Upgrade.PresetVersionID).
			Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}}).
			Scan(&locked).Error; err != nil {
			return application.ConnectionConfig{}, err
		}
		if err := tx.Table("catalog.provider").
			Select("1").
			Where("id = ?", id).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&locked).Error; err != nil {
			return application.ConnectionConfig{}, err
		}
		preview, err := previewConfigUpgrade(tx, id, input.Upgrade)
		if err != nil {
			return application.ConnectionConfig{}, err
		}
		if preview.Hash != input.PreviewHash {
			return application.ConnectionConfig{}, application.ErrPresetConflict
		}
		// First release permits only the original adapter and official endpoint.
		if input.Resolution.AdapterKey != preview.Current.Config.AdapterKey || input.Resolution.BaseURL != preview.Current.Config.BaseURL {
			return application.ConnectionConfig{}, domain.ErrInvalidPreset
		}
		data, err := json.Marshal(input.Resolution)
		if err != nil {
			return application.ConnectionConfig{}, err
		}
		sum := sha256.Sum256(data)
		result := application.ConnectionConfig{ID: uuid.New(), ProviderID: id, PresetVersionID: input.Upgrade.PresetVersionID, Version: preview.Current.Version + 1, Config: input.Resolution}
		presetVersionID := result.PresetVersionID
		if err := tx.Create(&providerConfigVersionInsertRow{
			ID:              result.ID,
			ProviderID:      id,
			PresetVersionID: &presetVersionID,
			VersionNo:       result.Version,
			Config:          platformdb.JSONB(data),
			ContentHash:     hex.EncodeToString(sum[:]),
		}).Error; err != nil {
			return application.ConnectionConfig{}, err
		}
		if err := tx.Table("catalog.provider").
			Where("id = ?", id).
			Updates(map[string]any{
				"current_config_version_id": result.ID,
				"revision":                  gorm.Expr("revision + 1"),
				"update_time":               gorm.Expr("now()"),
			}).Error; err != nil {
			return application.ConnectionConfig{}, err
		}
		return result, nil
	})
}
