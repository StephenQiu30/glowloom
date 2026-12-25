package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/paramvalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/pricevalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type modelReleaseInsertRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	ModelID         uuid.UUID        `gorm:"column:model_id"`
	ModelVersionID  uuid.UUID        `gorm:"column:model_version_id"`
	PriceVersionID  uuid.UUID        `gorm:"column:price_version_id"`
	ConfigVersionID uuid.UUID        `gorm:"column:config_version_id"`
	UpstreamCost    platformdb.JSONB `gorm:"column:upstream_cost;type:jsonb"`
}

func (modelReleaseInsertRow) TableName() string { return "catalog.model_release" }

type capabilityDefaultInsertRow struct {
	Capability string    `gorm:"column:capability"`
	ReleaseID  uuid.UUID `gorm:"column:release_id"`
}

func (capabilityDefaultInsertRow) TableName() string { return "catalog.capability_default" }

type releaseRow struct {
	application.ModelRelease `gorm:"embedded"`
	Cost                     platformdb.JSONB
	Modes                    platformdb.JSONB
	Validated                platformdb.JSONB
	DisplayName              string
	BatchDraft               bool
}

const releaseFields = `r.onboarding_check_id,r.id,r.model_id,r.model_version_id,r.price_version_id,r.config_version_id,r.status,r.revision,r.upstream_cost AS cost,r.create_time AS created_at,
 to_jsonb(v.modes) AS modes,COALESCE((SELECT jsonb_agg(DISTINCT x.mode) FROM catalog.model_validation x
 JOIN catalog.provider_credential c ON c.id=x.credential_id AND c.status='active' AND NOT c.is_delete
 JOIN catalog.provider_config_version cfg ON cfg.id=r.config_version_id AND cfg.provider_id=c.provider_id
 JOIN catalog.provider p ON p.id=cfg.provider_id AND p.current_config_version_id=cfg.id AND NOT p.is_delete
 JOIN operation.operation op ON op.id=x.operation_id AND op.status='completed' AND NOT op.is_delete
 JOIN operation.provider_binding b ON b.operation_id=op.id AND b.release_id=x.release_id
 JOIN operation.provider_credential_binding k ON k.operation_id=op.id AND k.credential_id=x.credential_id
 WHERE op.mode=x.mode AND op.model_profile_version_id=r.model_version_id AND op.price_rule_version_id=r.price_version_id AND x.release_id=r.id AND x.status='succeeded' AND x.adapter_version='ai-provider-v1' AND x.evidence->>'kind'='real_provider'), '[]'::jsonb) AS validated`

func releaseQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("catalog.model_release AS r").
		Select(releaseFields).
		Joins("JOIN catalog.model_profile_version v ON v.id = r.model_version_id")
}

func readRelease(tx *gorm.DB, id uuid.UUID) (application.ModelRelease, error) {
	var row releaseRow
	r := releaseQuery(tx).Where("r.id = ?", id).Scan(&row)
	if r.Error != nil {
		return application.ModelRelease{}, r.Error
	}
	if r.RowsAffected != 1 {
		return application.ModelRelease{}, application.ErrModelNotFound
	}
	return decodeRelease(row)
}
func decodeRelease(row releaseRow) (application.ModelRelease, error) {
	if err := json.Unmarshal(row.Cost, &row.UpstreamCost); err != nil {
		return application.ModelRelease{}, err
	}
	if err := json.Unmarshal(row.Modes, &row.RequiredModes); err != nil {
		return application.ModelRelease{}, err
	}
	if err := json.Unmarshal(row.Validated, &row.ValidatedModes); err != nil {
		return application.ModelRelease{}, err
	}
	return row.ModelRelease, nil
}

// ListModelReleases reports evidence tied to the current credential, never guesses.
func (s *Store) ListModelReleases(ctx context.Context, actor identityapp.Principal, id uuid.UUID) ([]application.ModelRelease, error) {
	items := []application.ModelRelease{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		var rows []releaseRow
		modelExistsSub := tx.Table("catalog.model_profile AS m").
			Select("1").
			Where("m.id = r.model_id AND NOT m.is_delete")
		if err := releaseQuery(tx).
			Where("r.model_id = ? AND EXISTS (?)", id, modelExistsSub).
			Order("r.create_time DESC, r.id").
			Limit(200).
			Scan(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			item, err := decodeRelease(row)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return nil
	})
	return items, err
}

// CreateModelRelease accepts only versions belonging to the same provider/model.
func (s *Store) CreateModelRelease(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.CreateReleaseInput) (application.ModelRelease, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "release.create", id, input.RequestID, input, func(tx *gorm.DB) (application.ModelRelease, error) {
		if err := validateReleaseContract(tx, id, input); err != nil {
			return application.ModelRelease{}, err
		}
		releaseID := uuid.New()
		cost := platformdb.JSONB("{}")
		if input.UpstreamCost != (application.UpstreamCost{}) {
			rawCost, err := json.Marshal(input.UpstreamCost)
			if err != nil {
				return application.ModelRelease{}, err
			}
			cost = platformdb.JSONB(rawCost)
		}
		if err := tx.Create(&modelReleaseInsertRow{
			ID:              releaseID,
			ModelID:         id,
			ModelVersionID:  input.ModelVersionID,
			PriceVersionID:  input.PriceVersionID,
			ConfigVersionID: input.ConfigVersionID,
			UpstreamCost:    cost,
		}).Error; err != nil {
			return application.ModelRelease{}, err
		}
		return readRelease(tx, releaseID)
	})
}

// ActivateModelRelease atomically switches the model and optional default after
// locking emergency controls, provider, credential and model in that order.
func (s *Store) ActivateModelRelease(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.ActivateReleaseInput) (application.ModelRelease, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "release.activate", id, input.RequestID, input, func(tx *gorm.DB) (application.ModelRelease, error) {
		var binding struct{ ModelID, ProviderID, ConfigID uuid.UUID }
		r := tx.Table("catalog.model_release AS r").
			Select("r.model_id, m.provider_id, r.config_version_id AS config_id").
			Joins("JOIN catalog.model_profile m ON m.id = r.model_id").
			Where("r.id = ?", id).
			Scan(&binding)
		if r.Error != nil {
			return application.ModelRelease{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.ModelRelease{}, application.ErrModelNotFound
		}
		var present int
		r = tx.Table("catalog.provider_preset AS p").
			Select("1").
			Joins("JOIN catalog.provider_preset_version v ON v.preset_id = p.id").
			Joins("JOIN catalog.provider_config_version c ON c.preset_version_id = v.id").
			Where("c.id = ? AND NOT p.emergency_disabled", binding.ConfigID).
			Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}}).
			Scan(&present)
		if r.Error != nil {
			return application.ModelRelease{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.ModelRelease{}, application.ErrPresetUnavailable
		}
		var provider struct {
			Status, AdapterKey     string
			CurrentConfigVersionID uuid.UUID
		}
		r = tx.Table("catalog.provider").
			Select("status, adapter_key, current_config_version_id").
			Where("id = ? AND NOT is_delete", binding.ProviderID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&provider)
		if r.Error != nil {
			return application.ModelRelease{}, r.Error
		}
		if r.RowsAffected != 1 || provider.Status == "archived" || (!input.EnableProvider && provider.Status != "active") {
			return application.ModelRelease{}, application.ErrProviderUnavailable
		}
		var credential struct{ ID uuid.UUID }
		r = tx.Table("catalog.provider_credential").
			Select("id").
			Where("provider_id = ? AND status = 'active' AND NOT is_delete", binding.ProviderID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&credential)
		if r.Error != nil {
			return application.ModelRelease{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.ModelRelease{}, application.ErrCredentialNotFound
		}
		var model struct {
			Revision        int64
			ActiveReleaseID *uuid.UUID
			Capability      string
			Status          string
		}
		r = tx.Table("catalog.model_profile").
			Select("revision, active_release_id, capability, status").
			Where("id = ? AND NOT is_delete", binding.ModelID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&model)
		if r.Error != nil {
			return application.ModelRelease{}, r.Error
		}
		if r.RowsAffected != 1 || model.Status == "archived" || model.Revision != input.ExpectedModelRevision || !equalNullableUUID(model.ActiveReleaseID, input.ExpectedActiveReleaseID) {
			return application.ModelRelease{}, application.ErrPresetConflict
		}
		var revision int64
		if err := tx.Table("catalog.model_release").
			Select("revision").
			Where("id = ?", id).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&revision).Error; err != nil {
			return application.ModelRelease{}, err
		}
		if revision != input.ExpectedRevision {
			return application.ModelRelease{}, application.ErrPresetConflict
		}
		isCurrentRelease := model.ActiveReleaseID != nil && *model.ActiveReleaseID == id
		resumeCurrent := isCurrentRelease && (model.Status == "disabled" || provider.Status == "disabled")
		var eligible bool
		if err := tx.Table("catalog.model_release AS r").
			Select("(r.status IN ('draft', 'retired') OR (r.status = 'active' AND ?)) AND price.effective_from <= now() AND NOT price.is_delete AND NOT v.is_delete", resumeCurrent).
			Joins("JOIN catalog.model_profile_version v ON v.id = r.model_version_id").
			Joins("JOIN catalog.price_rule_version price ON price.id = r.price_version_id").
			Where("r.id = ?", id).
			Scan(&eligible).Error; err != nil {
			return application.ModelRelease{}, err
		}
		if !eligible {
			return application.ModelRelease{}, application.ErrReleaseUnverified
		}
		release, err := readRelease(tx, id)
		if err != nil {
			return application.ModelRelease{}, err
		}
		if input.CredentialCheckID == nil {
			if !allReleaseModesVerified(release) {
				return application.ModelRelease{}, application.ErrReleaseUnverified
			}
		} else {
			// Older Vercel checks used the public model catalog. Only the
			// newer auth-only probe completes without directory discovery.
			vercel := provider.AdapterKey == "vercel"
			var verifiedCount int64
			if err := tx.Table("catalog.provider_check").
				Where("id = ? AND provider_id = ? AND config_version_id = ? AND credential_id = ? AND kind = 'credential_auth' AND status = 'completed' AND auth_result = 'ok' AND adapter_result = 'ok' AND completed_at IS NOT NULL AND (NOT ? OR discovery_result = 'unsupported')",
					*input.CredentialCheckID, binding.ProviderID, binding.ConfigID, credential.ID, vercel).
				Limit(1).
				Count(&verifiedCount).Error; err != nil {
				return application.ModelRelease{}, err
			}
			if verifiedCount == 0 || provider.CurrentConfigVersionID != binding.ConfigID {
				return application.ModelRelease{}, application.ErrReleaseUnverified
			}
			if err := validateReleaseContract(tx, binding.ModelID, application.CreateReleaseInput{
				ModelVersionID: release.ModelVersionID, PriceVersionID: release.PriceVersionID, ConfigVersionID: release.ConfigVersionID,
			}); err != nil {
				return application.ModelRelease{}, err
			}
		}
		if input.EnableProvider && provider.Status != "active" {
			if err := requireReviewedLegacyReleases(tx, binding.ProviderID, binding.ModelID); err != nil {
				return application.ModelRelease{}, err
			}
		}
		// Replacing a default release requires an explicit concurrent default switch.
		if !input.SetDefault && model.ActiveReleaseID != nil && !isCurrentRelease {
			var pinnedCount int64
			if err := tx.Table("catalog.capability_default").
				Where("release_id = ?", *model.ActiveReleaseID).
				Limit(1).
				Count(&pinnedCount).Error; err != nil {
				return application.ModelRelease{}, err
			}
			if pinnedCount > 0 {
				return application.ModelRelease{}, application.ErrPresetConflict
			}
		}
		if input.SetDefault {
			if err := advisoryXactLock(tx, "catalog.default/"+model.Capability); err != nil {
				return application.ModelRelease{}, err
			}
			var current application.CapabilityDefault
			r := tx.Table("catalog.capability_default").
				Select("capability, release_id, revision").
				Where("capability = ?", model.Capability).
				Clauses(clause.Locking{Strength: "UPDATE"}).
				Scan(&current)
			if r.Error != nil {
				return application.ModelRelease{}, r.Error
			}
			if current.Revision != input.ExpectedDefaultRevision {
				return application.ModelRelease{}, application.ErrPresetConflict
			}
			if err := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{{Name: "capability"}},
				DoUpdates: clause.Assignments(map[string]any{
					"release_id":  gorm.Expr("EXCLUDED.release_id"),
					"revision":    gorm.Expr("catalog.capability_default.revision + 1"),
					"update_time": gorm.Expr("now()"),
				}),
			}).Create(&capabilityDefaultInsertRow{
				Capability: model.Capability,
				ReleaseID:  id,
			}).Error; err != nil {
				return application.ModelRelease{}, err
			}
		}
		if model.ActiveReleaseID != nil && !isCurrentRelease {
			if err := tx.Table("catalog.model_release").
				Where("id = ?", *model.ActiveReleaseID).
				Updates(map[string]any{
					"status":   "retired",
					"revision": gorm.Expr("revision + 1"),
				}).Error; err != nil {
				return application.ModelRelease{}, err
			}
		}
		if err := tx.Table("catalog.model_release").
			Where("id = ?", id).
			Updates(map[string]any{
				"status":       "active",
				"revision":     gorm.Expr("revision + 1"),
				"activated_at": gorm.Expr("now()"),
			}).Error; err != nil {
			return application.ModelRelease{}, err
		}
		if err := tx.Table("catalog.model_profile").
			Where("id = ?", binding.ModelID).
			Updates(map[string]any{
				"active_release_id": id,
				"status":            "active",
				"revision":          gorm.Expr("revision + 1"),
				"update_time":       gorm.Expr("now()"),
			}).Error; err != nil {
			return application.ModelRelease{}, err
		}
		if input.EnableProvider {
			if err := tx.Table("catalog.provider").
				Where("id = ? AND status <> 'active'", binding.ProviderID).
				Updates(map[string]any{
					"status":      "active",
					"revision":    gorm.Expr("revision + 1"),
					"update_time": gorm.Expr("now()"),
				}).Error; err != nil {
				return application.ModelRelease{}, err
			}
		}
		return readRelease(tx, id)
	})
}
func allReleaseModesVerified(release application.ModelRelease) bool {
	return len(release.RequiredModes) > 0 && !slices.ContainsFunc(release.RequiredModes, func(mode string) bool {
		return !slices.Contains(release.ValidatedModes, mode)
	})
}

// A disabled connection cannot restore unrelated historical releases via a verified sibling.
func requireReviewedLegacyReleases(tx *gorm.DB, provider, replacingModel uuid.UUID) error {
	var rows []releaseRow
	if err := releaseQuery(tx).
		Joins("JOIN catalog.model_profile m ON m.active_release_id = r.id").
		Where("m.provider_id = ? AND m.id <> ? AND m.status = 'active' AND NOT m.is_delete AND r.status = 'active' AND r.onboarding_check_id IS NOT NULL", provider, replacingModel).
		Scan(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		release, err := decodeRelease(row)
		if err != nil {
			return err
		}
		if !allReleaseModesVerified(release) {
			return application.ErrReleaseUnverified
		}
	}
	return nil
}

func equalNullableUUID(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// ListCapabilityDefaults reads only explicit published defaults.
func (s *Store) ListCapabilityDefaults(ctx context.Context, actor identityapp.Principal) ([]application.CapabilityDefault, error) {
	items := []application.CapabilityDefault{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		return tx.Table("catalog.capability_default").
			Select("capability, release_id, revision").
			Order("capability").
			Scan(&items).Error
	})
	if err != nil {
		return nil, fmt.Errorf("read capability defaults: %w", err)
	}
	return items, nil
}

// validateInstalledReleaseContract is shared by publication and availability.
func validateInstalledReleaseContract(tx *gorm.DB, modelID uuid.UUID, input application.CreateReleaseInput) error {
	var found int
	r := tx.Table("catalog.model_profile AS m").
		Select("1").
		Joins("JOIN catalog.model_profile_version v ON v.model_profile_id = m.id AND NOT v.is_delete").
		Joins("JOIN catalog.price_rule_version price ON price.model_profile_id = m.id AND NOT price.is_delete").
		Joins("JOIN catalog.provider_config_version config ON config.provider_id = m.provider_id").
		Joins("JOIN catalog.provider_preset_version pv ON pv.id = config.preset_version_id").
		Joins("JOIN catalog.provider_preset preset ON preset.id = pv.preset_id AND NOT preset.emergency_disabled").
		Where(`m.id = ? AND v.id = ? AND price.id = ? AND config.id = ? AND NOT m.is_delete
 AND ((m.capability='text.generate' AND price.unit IN ('per_request','per_1k_tokens') AND v.modes <@ ARRAY['text_to_text']::text[])
 OR (m.capability='audio.generate' AND config.config->>'adapter_key'='volcengine_speech' AND v.provider_model_id='seed-tts-2.0' AND v.modes=ARRAY['text2audio']::text[] AND price.unit IN ('per_request','per_1k_chars') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('speaker','speech_rate','loudness_rate')))
 OR (m.capability='audio.generate' AND config.config->>'adapter_key'='volcengine_speech' AND v.provider_model_id='seed-audio-1.0' AND v.modes=ARRAY['omni_audio']::text[] AND price.unit IN ('per_request','per_second') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('speech_rate','loudness_rate','pitch_rate','enable_subtitle')))
 OR (m.capability='audio.generate' AND config.config->>'adapter_key'='volcengine_music' AND v.provider_model_id='v5.0' AND v.modes <@ ARRAY['music_song','music_instrumental']::text[] AND price.unit IN ('per_request','per_second') AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('duration_ms','music_input')))
 OR (m.capability='image.generate' AND price.unit IN ('per_request','per_image'))
 OR (m.capability='video.generate' AND price.unit IN ('per_request','per_second','per_1k_tokens')))
 AND (m.capability='image.generate' OR (v.limits->>'max_outputs')::int=1)
 AND v.supports_query=(m.capability='video.generate' OR config.config->>'adapter_key'='volcengine_music')
 AND (NOT v.limits ? 'provider_endpoint' OR (config.config->>'adapter_key'='openrouter' AND m.capability IN ('text.generate','image.generate')))
 AND v.queue='provider' AND v.moderation='provider' AND NOT v.supports_cancel AND NOT v.supports_callback
 AND ((m.capability='video.generate' AND config.config->>'adapter_key' IN ('openrouter','volcengine_ark'))
 OR (m.capability='video.generate' AND config.config->>'adapter_key'='volcengine_avatar' AND v.provider_model_id='jimeng_realman_avatar_picture_omni_v15' AND v.modes=ARRAY['avatar']::text[] AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('output_resolution','pe_fast_mode')))
 OR (m.capability='video.generate' AND config.config->>'adapter_key'='volcengine_motion' AND v.provider_model_id='jimeng_dreamactor_m20_gen_video' AND v.modes=ARRAY['motion']::text[] AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('cut_result_first_second_switch')))
 OR (m.capability='text.generate' AND config.config->>'adapter_key' IN ('openrouter','volcengine_ark','byteplus','deepseek','openai','vercel'))
 OR (m.capability='audio.generate' AND config.config->>'adapter_key' IN ('volcengine_speech','volcengine_music'))
 OR (m.capability='image.generate' AND config.config->>'adapter_key' IN ('openai','vercel') AND v.modes=ARRAY['text2image']::text[] AND (v.limits->>'max_outputs')::int=1 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.param_schema) field WHERE field->>'field' NOT IN ('size','quality')))
 OR (m.capability='image.generate' AND (config.config->>'adapter_key' IN ('openrouter','volcengine_ark') OR (config.config->>'adapter_key'='byteplus' AND (v.limits->>'max_outputs')::int=1))))`,
			modelID, input.ModelVersionID, input.PriceVersionID, input.ConfigVersionID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "preset, m", Raw: true}}).
		Scan(&found)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrModelSourceUnavailable
	}
	return nil
}

// validateReleaseContract shares portable-template checks with releases assembled
// from separately published versions. It runs inside the caller transaction.
func validateReleaseContract(tx *gorm.DB, modelID uuid.UUID, input application.CreateReleaseInput) error {
	if err := validateInstalledReleaseContract(tx, modelID, input); err != nil {
		return err
	}
	var row struct {
		ID, ModelID                                     uuid.UUID
		VersionNo                                       int
		ProviderModelID                                 string
		ModesJSON, ConfigJSON, Limits, ParamSchema      platformdb.JSONB
		Capability, Queue                               string
		Moderation                                      domain.Moderation
		SupportsQuery, SupportsCancel, SupportsCallback bool
		ExpectedMaxMS                                   int
	}
	r := tx.Table("catalog.model_profile_version AS v").
		Select(`v.id, v.model_profile_id AS model_id, v.version_no, v.provider_model_id, to_jsonb(v.modes) AS modes_json,
			v.limits, v.param_schema, v.supports_query, v.supports_cancel, v.supports_callback, v.expected_max_ms, v.moderation, v.queue,
			config.config AS config_json, m.capability`).
		Joins("JOIN catalog.model_profile m ON m.id = v.model_profile_id").
		Joins("JOIN catalog.provider_config_version config ON config.provider_id = m.provider_id").
		Where("v.id = ? AND m.id = ? AND config.id = ?", input.ModelVersionID, modelID, input.ConfigVersionID).
		Scan(&row)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrModelSourceUnavailable
	}
	version := domain.ModelVersion{
		ID: row.ID, ModelID: row.ModelID, VersionNo: row.VersionNo, ProviderModelID: row.ProviderModelID,
		Limits: json.RawMessage(row.Limits), ParamSchema: json.RawMessage(row.ParamSchema), ExpectedMaxMS: row.ExpectedMaxMS,
		Queue: row.Queue, Moderation: row.Moderation, SupportsQuery: row.SupportsQuery,
		SupportsCancel: row.SupportsCancel, SupportsCallback: row.SupportsCallback,
	}
	var config domain.ProviderConfig
	if json.Unmarshal(row.ModesJSON, &version.Modes) != nil || json.Unmarshal(row.ConfigJSON, &config) != nil {
		return application.ErrModelSourceUnavailable
	}
	if !domain.SupportsReleaseMedia(config.AdapterKey, row.Capability, version) {
		return application.ErrModelSourceUnavailable
	}
	if err := validatePinnedModelVersion(tx, version); err != nil {
		return application.ErrModelSourceUnavailable
	}
	price, err := readReleasePrice(tx, modelID, input.PriceVersionID)
	if err != nil {
		return err
	}
	params, err := paramvalidation.NewValidator()
	if err != nil {
		return err
	}
	if params.Validate(version) != nil || pricevalidation.ValidateModel(config, row.Capability, version, price) != nil {
		return application.ErrModelSourceUnavailable
	}
	procurementID, err := price.ProcurementVersion()
	if err != nil {
		return application.ErrModelSourceUnavailable
	}
	if procurementID == uuid.Nil {
		return nil
	}
	// GPT Image requires a token meter that this image adapter has not
	// published yet. A flat retail rule cannot stand in for supplier evidence.
	switch version.ProviderModelID {
	case "gpt-image-2", "gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst", "gpt-image-2.5-flare":
		return application.ErrModelSourceUnavailable
	}
	procurement, err := readReleasePrice(tx, modelID, procurementID)
	if err != nil {
		return err
	}
	if pricevalidation.ValidateProcurement(price, procurement) != nil ||
		pricevalidation.ValidateModel(config, row.Capability, version, procurement) != nil {
		return application.ErrModelSourceUnavailable
	}
	return nil
}

func readReleasePrice(tx *gorm.DB, modelID, priceID uuid.UUID) (domain.PriceRuleVersion, error) {
	// Price versions are append-only for the application role. Release creation
	// already locks the model; a row lock here would require price UPDATE access.
	var price domain.PriceRuleVersion
	r := tx.Table("catalog.price_rule_version").
		Select("id, model_profile_id AS model_id, version_no, unit, rule, currency, fx_rate_to_cny::text AS fx_rate_to_cny, effective_from, source_url, reviewed_at").
		Where("id = ? AND model_profile_id = ? AND NOT is_delete", priceID, modelID).
		Scan(&price)
	if r.Error != nil {
		return price, r.Error
	}
	if r.RowsAffected != 1 {
		return price, application.ErrModelSourceUnavailable
	}
	return price, nil
}
