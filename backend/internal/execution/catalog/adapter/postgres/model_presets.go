package postgres

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// readModelCatalog resolves only the persisted snapshot pinned by the connection.
// A missing seed is never replaced by a separate compiled catalog.
func readModelCatalog(tx *gorm.DB, versionID uuid.UUID, document domain.PresetDocument) (domain.ModelCandidateCatalog, error) {
	if document.Config.IsCustomGateway() {
		return domain.ModelCatalogForPreset(domain.PresetDocument{SchemaVersion: 1, Config: document.Config}, domain.ModelCandidateCatalog{Version: versionID.String(), Models: []domain.ModelCandidatePreset{}}), nil
	}
	var rows []struct{ Payload platformdb.JSONB }
	if err := tx.Table("catalog.model_preset").
		Select("payload").
		Where("preset_version_id = ?", versionID).
		Order("ordinal, model_key").
		Scan(&rows).Error; err != nil {
		return domain.ModelCandidateCatalog{}, fmt.Errorf("read model preset snapshot: %w", err)
	}
	source := domain.ModelCandidateCatalog{Version: versionID.String(), Models: []domain.ModelCandidatePreset{}}
	for _, row := range rows {
		var candidate domain.ModelCandidatePreset
		if err := json.Unmarshal(row.Payload, &candidate); err != nil {
			return domain.ModelCandidateCatalog{}, fmt.Errorf("decode model preset snapshot: %w", err)
		}
		if candidate.Key == "" || candidate.AdapterKey != document.Config.AdapterKey {
			return domain.ModelCandidateCatalog{}, domain.ErrInvalidPreset
		}
		source.Models = append(source.Models, candidate)
	}
	return domain.ModelCatalogForPreset(document, source), nil
}

// copyModelPresets copies public candidates in the same version-creation transaction.
// Older versions retain their own parameters and never follow a changing head.
func copyModelPresets(tx *gorm.DB, presetID, versionID uuid.UUID, document domain.PresetDocument) error {
	if document.Config.IsCustomGateway() {
		return nil
	}
	var source struct{ ID uuid.UUID }
	if err := tx.Table("catalog.provider_preset_version").
		Select("id").
		Where("preset_id = ? AND id <> ?", presetID, versionID).
		Order("version_no DESC").
		Limit(1).
		Scan(&source).Error; err != nil {
		return err
	}
	if source.ID == uuid.Nil {
		if err := tx.Table("catalog.provider_preset AS p").
			Select("v.id").
			Joins("JOIN catalog.provider_preset_version AS v ON v.preset_id = p.parent_id").
			Where("p.id = ?", presetID).
			Order("v.version_no DESC").
			Limit(1).
			Scan(&source).Error; err != nil {
			return err
		}
	}
	if source.ID == uuid.Nil {
		if err := tx.Table("catalog.provider_preset AS p").
			Select("v.id").
			Joins("JOIN catalog.provider_preset_version AS v ON v.preset_id = p.id").
			Where("p.origin = 'builtin' AND v.payload->'config'->>'adapter_key' = ?", document.Config.AdapterKey).
			Order("v.version_no DESC, p.id").
			Limit(1).
			Scan(&source).Error; err != nil {
			return err
		}
	}
	if source.ID == uuid.Nil {
		return nil
	}
	var rows []struct {
		ModelKey    string
		Ordinal     int
		Payload     platformdb.JSONB
		ContentHash string
	}
	if err := tx.Table("catalog.model_preset").
		Select("model_key, ordinal, payload, content_hash").
		Where("preset_version_id = ?", source.ID).
		Order("ordinal").
		Scan(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		var model domain.ModelCandidatePreset
		if err := json.Unmarshal(row.Payload, &model); err != nil {
			return err
		}
		if model.AdapterKey != document.Config.AdapterKey {
			continue
		}
		if err := tx.Create(&modelPresetInsertRow{
			PresetVersionID: versionID,
			ModelKey:        row.ModelKey,
			Ordinal:         row.Ordinal,
			Payload:         row.Payload,
			ContentHash:     row.ContentHash,
		}).Error; err != nil {
			return err
		}
	}
	return nil
}

type modelPresetInsertRow struct {
	PresetVersionID uuid.UUID        `gorm:"column:preset_version_id"`
	ModelKey        string           `gorm:"column:model_key"`
	Ordinal         int              `gorm:"column:ordinal"`
	Payload         platformdb.JSONB `gorm:"column:payload;type:jsonb"`
	ContentHash     string           `gorm:"column:content_hash"`
}

func (modelPresetInsertRow) TableName() string { return "catalog.model_preset" }

// validatePinnedModelVersion checks the source snapshot, not an editable form field.
func validatePinnedModelVersion(tx *gorm.DB, version domain.ModelVersion) error {
	var row struct{ CandidateSnapshot platformdb.JSONB }
	if err := tx.Table("catalog.model_profile").
		Select("candidate_snapshot").
		Where("id = ? AND NOT is_delete", version.ModelID).
		Scan(&row).Error; err != nil {
		return err
	}
	if len(row.CandidateSnapshot) == 0 {
		return nil
	}
	var source domain.ModelCandidateSelection
	if err := json.Unmarshal(row.CandidateSnapshot, &source); err != nil {
		return domain.ErrInvalidModelVersion
	}
	return source.Model.ValidatePinnedVersion(version)
}
