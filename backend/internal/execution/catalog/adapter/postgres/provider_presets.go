package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/presetvalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type providerPresetInsertRow struct {
	ID       uuid.UUID  `gorm:"column:id"`
	Slug     string     `gorm:"column:slug"`
	Origin   string     `gorm:"column:origin"`
	ParentID *uuid.UUID `gorm:"column:parent_id"`
}

func (providerPresetInsertRow) TableName() string { return "catalog.provider_preset" }

type providerPresetVersionInsertRow struct {
	ID          uuid.UUID        `gorm:"column:id"`
	PresetID    uuid.UUID        `gorm:"column:preset_id"`
	VersionNo   int              `gorm:"column:version_no"`
	Payload     platformdb.JSONB `gorm:"column:payload;type:jsonb"`
	ContentHash string           `gorm:"column:content_hash"`
}

func (providerPresetVersionInsertRow) TableName() string { return "catalog.provider_preset_version" }

func requirePlatformCatalogAdmin(tx *gorm.DB, actors ActorAccessFactory, actor identityapp.Principal) error {
	if actors == nil || actors(tx) == nil {
		return identityapp.ErrForbidden
	}
	return actors(tx).CheckPlatformSession(tx.Statement.Context, actor, time.Now)
}
func (s *Store) requirePlatformAdmin(tx *gorm.DB, actor identityapp.Principal) error {
	return requirePlatformCatalogAdmin(tx, s.actors, actor)
}

// catalogMutation stores only nonsecret request fingerprints and safe receipts.
// A transaction-level advisory lock closes the concurrent first-use race.
func catalogMutation[T any](ctx context.Context, db *gorm.DB, actors ActorAccessFactory, actor identityapp.Principal, action string, target, requestID uuid.UUID, input any, mutate func(*gorm.DB) (T, error)) (T, error) {
	return catalogRequest(ctx, db, actors, actor, action, target, requestID, input, true, mutate)
}

func catalogRequest[T any](ctx context.Context, db *gorm.DB, actors ActorAccessFactory, actor identityapp.Principal, action string, target, requestID uuid.UUID, input any, audit bool, mutate func(*gorm.DB) (T, error)) (T, error) {
	var output T
	encoded, err := json.Marshal(input)
	if err != nil {
		return output, err
	}
	digest := sha256.Sum256(encoded)
	fingerprint := hex.EncodeToString(digest[:])
	err = db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, actors, actor); err != nil {
			return err
		}
		lockKey := actor.ID.String() + "/" + action + "/" + target.String() + "/" + requestID.String()
		if err := advisoryXactLock(tx, lockKey); err != nil {
			return err
		}
		var receipt struct {
			Fingerprint string
			Result      platformdb.JSONB
		}
		r := tx.Table("catalog.config_request").
			Select("fingerprint, result").
			Where("actor_id = ? AND action = ? AND target_id = ? AND request_id = ?", actor.ID, action, target, requestID).
			Scan(&receipt)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if receipt.Fingerprint != fingerprint {
				return application.ErrPresetConflict
			}
			return json.Unmarshal(receipt.Result, &output)
		}
		output, err = mutate(tx)
		if err != nil {
			return err
		}
		data, err := json.Marshal(output)
		if err != nil {
			return err
		}
		if err := tx.Create(&configRequestInsertRow{
			ActorID:     actor.ID,
			Action:      action,
			TargetID:    target,
			RequestID:   requestID,
			Fingerprint: fingerprint,
			Result:      platformdb.JSONB(data),
		}).Error; err != nil {
			return err
		}
		if !audit {
			return nil
		}
		eventID := uuid.New()
		event, err := json.Marshal(map[string]any{"event_id": eventID, "event_type": "glowloom.audit.recorded", "occurred_at": time.Now().UTC(), "org_id": actor.OrgID, "actor": map[string]any{"kind": "user", "id": actor.ID}, "aggregate": map[string]any{"type": "audit", "id": eventID}, "data": map[string]any{"action": action, "object": map[string]any{"type": "catalog", "id": target}, "request_id": requestID}})
		if err != nil {
			return err
		}
		return tx.Create(&outboxInsertRow{
			ID:           eventID,
			Topic:        "glowloom.audit.recorded",
			PartitionKey: actor.OrgID.String(),
			Payload:      platformdb.JSONB(event),
		}).Error
	})
	if err != nil {
		return output, fmt.Errorf("catalog %s: %w", action, mapPresetConflict(err))
	}
	return output, nil
}

func mapPresetConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return application.ErrPresetConflict
	}
	return err
}

type presetRow struct {
	ID, VersionID               uuid.UUID
	ParentID                    *uuid.UUID
	Slug, Origin                string
	Archived, EmergencyDisabled bool
	Revision                    int64
	Version                     int
	UpdatedAt                   time.Time
	Payload                     platformdb.JSONB
}

func (row presetRow) preset() (domain.Preset, error) {
	p := domain.Preset{ID: row.ID, VersionID: row.VersionID, ParentID: row.ParentID, Slug: row.Slug, Origin: row.Origin, Archived: row.Archived, EmergencyDisabled: row.EmergencyDisabled, Revision: row.Revision, Version: row.Version, UpdatedAt: row.UpdatedAt}
	err := json.Unmarshal(row.Payload, &p.Document)
	return p, err
}

func presetQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("catalog.provider_preset AS p").
		Select("p.id, p.slug, p.origin, p.parent_id, p.archived, p.emergency_disabled, p.revision, p.update_time AS updated_at, v.id AS version_id, v.version_no AS version, v.payload").
		Joins("JOIN LATERAL (SELECT * FROM catalog.provider_preset_version WHERE preset_id = p.id ORDER BY version_no DESC LIMIT 1) v ON true")
}

func readPreset(tx *gorm.DB, id uuid.UUID) (domain.Preset, error) {
	var row presetRow
	r := presetQuery(tx).Where("p.id = ?", id).Scan(&row)
	if r.Error != nil {
		return domain.Preset{}, r.Error
	}
	if r.RowsAffected != 1 {
		return domain.Preset{}, application.ErrPresetNotFound
	}
	preset, err := row.preset()
	if err != nil {
		return domain.Preset{}, err
	}
	preset.ModelCatalog, err = readModelCatalog(tx, preset.VersionID, preset.Document)
	return preset, err
}

// ListPresets reads an authorized bounded registry, including archived entries.
func (s *Store) ListPresets(ctx context.Context, actor identityapp.Principal) ([]domain.Preset, error) {
	items := []domain.Preset{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		var rows []presetRow
		if err := presetQuery(tx).Order("p.origin, p.slug").Limit(200).Scan(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			preset, err := row.preset()
			if err != nil {
				return err
			}
			preset.ModelCatalog, err = readModelCatalog(tx, preset.VersionID, preset.Document)
			if err != nil {
				return err
			}
			items = append(items, preset)
		}
		return nil
	})
	return items, err
}

// SavePreset appends a custom version; builtins can only be copied.
func (s *Store) SavePreset(ctx context.Context, actor identityapp.Principal, input application.SavePresetInput) (domain.Preset, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "preset.save", input.ID, input.RequestID, input, func(tx *gorm.DB) (domain.Preset, error) {
		if err := presetvalidation.Validate(input.Document); err != nil {
			return domain.Preset{}, err
		}
		id := input.ID
		version := 1
		if id == uuid.Nil {
			id = uuid.New()
			if input.ParentID != nil {
				var present int
				r := tx.Table("catalog.provider_preset").
					Select("1").
					Where("id = ? AND NOT archived AND NOT emergency_disabled", *input.ParentID).
					Clauses(clause.Locking{Strength: "SHARE"}).
					Scan(&present)
				if r.Error != nil {
					return domain.Preset{}, r.Error
				}
				if r.RowsAffected != 1 {
					return domain.Preset{}, application.ErrPresetUnavailable
				}
			}
			if err := tx.Create(&providerPresetInsertRow{
				ID:       id,
				Slug:     input.Slug,
				Origin:   "custom",
				ParentID: input.ParentID,
			}).Error; err != nil {
				return domain.Preset{}, err
			}
		} else {
			r := tx.Table("catalog.provider_preset").
				Where("id = ? AND slug = ? AND origin = 'custom' AND revision = ? AND NOT archived AND NOT emergency_disabled", id, input.Slug, input.ExpectedRevision).
				Updates(map[string]any{
					"revision":    gorm.Expr("revision + 1"),
					"update_time": gorm.Expr("now()"),
				})
			if r.Error != nil {
				return domain.Preset{}, r.Error
			}
			if r.RowsAffected != 1 {
				return domain.Preset{}, application.ErrPresetConflict
			}
			if err := tx.Table("catalog.provider_preset_version").
				Select("COALESCE(max(version_no), 0) + 1").
				Where("preset_id = ?", id).
				Scan(&version).Error; err != nil {
				return domain.Preset{}, err
			}
		}
		payload, err := json.Marshal(input.Document)
		if err != nil {
			return domain.Preset{}, err
		}
		versionID := uuid.New()
		if err := tx.Create(&providerPresetVersionInsertRow{
			ID:          versionID,
			PresetID:    id,
			VersionNo:   version,
			Payload:     platformdb.JSONB(payload),
			ContentHash: input.Document.Digest(),
		}).Error; err != nil {
			return domain.Preset{}, err
		}
		if err := copyModelPresets(tx, id, versionID, input.Document); err != nil {
			return domain.Preset{}, err
		}
		return readPreset(tx, id)
	})
}

// SetPresetState does not alter connections already pinned to immutable versions.
func (s *Store) SetPresetState(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.PresetStateInput) (domain.Preset, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "preset.state", id, input.RequestID, input, func(tx *gorm.DB) (domain.Preset, error) {
		r := tx.Table("catalog.provider_preset").
			Where("id = ? AND revision = ?", id, input.ExpectedRevision).
			Updates(map[string]any{
				"archived":           input.Archived,
				"emergency_disabled": input.EmergencyDisabled,
				"revision":           gorm.Expr("revision + 1"),
				"update_time":        gorm.Expr("now()"),
			})
		if r.Error != nil {
			return domain.Preset{}, r.Error
		}
		if r.RowsAffected != 1 {
			return domain.Preset{}, application.ErrPresetConflict
		}
		return readPreset(tx, id)
	})
}

// ConnectPreset atomically creates the disabled provider and its initial snapshot.
func (s *Store) ConnectPreset(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.ConnectPresetInput) (application.PresetConnection, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "preset.connect", id, input.RequestID, input, func(tx *gorm.DB) (application.PresetConnection, error) {
		var row struct{ Payload platformdb.JSONB }
		latestSub := tx.Table("catalog.provider_preset_version AS latest").
			Select("max(latest.version_no)").
			Where("latest.preset_id = p.id")
		r := tx.Table("catalog.provider_preset AS p").
			Select("v.payload").
			Joins("JOIN catalog.provider_preset_version v ON v.preset_id = p.id").
			Where("p.id = ? AND v.id = ? AND NOT p.archived AND NOT p.emergency_disabled AND (NOT ? OR v.version_no = (?))", id, input.VersionID, input.SelectedModelsOnly, latestSub).
			Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p"}}).
			Scan(&row)
		if r.Error != nil {
			return application.PresetConnection{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.PresetConnection{}, application.ErrPresetUnavailable
		}
		var document domain.PresetDocument
		if err := json.Unmarshal(row.Payload, &document); err != nil {
			return application.PresetConnection{}, err
		}
		if err := document.Validate(); err != nil {
			return application.PresetConnection{}, err
		}
		if err := presetvalidation.Validate(document); err != nil {
			return application.PresetConnection{}, err
		}
		if input.DirectUse && (len(input.CandidateKeys) == 0 && len(input.CustomCandidates) == 0 && len(document.ModelTemplates) == 0) {
			return application.PresetConnection{}, domain.ErrInvalidPreset
		}
		config := document.Config
		if config.IsCustomGateway() && len(document.ModelTemplates) > 0 {
			return application.PresetConnection{}, domain.ErrInvalidPreset
		}
		catalog, err := readModelCatalog(tx, input.VersionID, document)
		if err != nil {
			return application.PresetConnection{}, err
		}
		candidates, err := catalog.Select(input.CatalogVersion, input.CandidateKeys)
		if err != nil {
			return application.PresetConnection{}, err
		}
		for _, custom := range input.CustomCandidates {
			if custom.DisplayName == "" || custom.ProviderModelID == "" || custom.Capability == "" {
				return application.PresetConnection{}, domain.ErrInvalidPreset
			}
			capBase := strings.TrimSuffix(custom.Capability, ".generate")
			if !slices.Contains(config.Capabilities, capBase) {
				return application.PresetConnection{}, domain.ErrInvalidPreset
			}
			if custom.Key == "" {
				custom.Key = "custom-" + uuid.New().String()[:8]
			}
			custom.Execution = nil
			custom.MeteringStrategy = ""
			custom.AdapterKey = config.AdapterKey
			custom.SourceURL = "custom://admin"
			custom.ReviewedAt = ""
			custom.Lifecycle = "unknown"
			if len(custom.Modes) == 0 {
				switch custom.Capability {
				case "text.generate":
					custom.Modes = []string{"text_to_text"}
				case "image.generate":
					custom.Modes = []string{"text2image"}
				}
			}
			candidates = append(candidates, custom)
		}
		for _, candidate := range candidates {
			for _, template := range document.ModelTemplates {
				if candidate.ProviderModelID != "" && candidate.ProviderModelID == template.ProviderModelID && candidate.Capability == template.Capability {
					if candidate.Key == template.Key {
						continue
					}
					return application.PresetConnection{}, domain.ErrInvalidPreset
				}
			}
		}
		if input.Name == "" {
			input.Name = document.Name + " · " + input.RequestID.String()[:8]
		}
		if err := validateProviderLogo(tx, actor, input.LogoAssetID); err != nil {
			return application.PresetConnection{}, err
		}
		providerID, configID := uuid.New(), uuid.New()
		if err := tx.Table("catalog.provider").Create(map[string]any{
			"id":                 providerID,
			"key":                input.Key,
			"name":               input.Name,
			"adapter_key":        config.AdapterKey,
			"region":             config.Region,
			"status":             "disabled",
			"concurrency_limit":  config.ConcurrencyLimit,
			"rate_limit_per_min": config.RateLimitPerMin,
			"logo_asset_id":      input.LogoAssetID,
		}).Error; err != nil {
			return application.PresetConnection{}, err
		}
		payload, err := json.Marshal(config)
		if err != nil {
			return application.PresetConnection{}, err
		}
		hash := sha256.Sum256(payload)
		if err := tx.Create(&providerConfigVersionInsertRow{
			ID:              configID,
			ProviderID:      providerID,
			PresetVersionID: &input.VersionID,
			VersionNo:       1,
			Config:          platformdb.JSONB(payload),
			ContentHash:     hex.EncodeToString(hash[:]),
		}).Error; err != nil {
			return application.PresetConnection{}, err
		}
		if err := tx.Table("catalog.provider").
			Where("id = ?", providerID).
			Update("current_config_version_id", configID).Error; err != nil {
			return application.PresetConnection{}, err
		}
		if input.SelectedModelsOnly {
			modelIDs, err := saveSelectedModelDrafts(tx, actor, providerID, catalog.Version, document.ModelTemplates, candidates)
			return application.PresetConnection{ProviderID: providerID, ModelIDs: modelIDs, Config: application.ConnectionConfig{ID: configID, ProviderID: providerID, PresetVersionID: input.VersionID, Version: 1, Config: config}}, err
		}
		modelIDs, err := s.instantiatePresetModels(ctx, tx, actor, providerID, configID, document)
		if err != nil {
			return application.PresetConnection{}, err
		}
		for _, candidate := range candidates {
			isFromTemplate := false
			for _, template := range document.ModelTemplates {
				if candidate.Key == template.Key {
					isFromTemplate = true
					break
				}
			}
			if isFromTemplate {
				continue
			}
			id, err := createPresetCandidate(tx, providerID, catalog.Version, candidate)
			if err != nil {
				return application.PresetConnection{}, err
			}
			if input.DirectUse {
				if err := instantiateOnboardingModel(tx, actor, id, 1, candidate); err != nil {
					return application.PresetConnection{}, fmt.Errorf("prepare preset model %q: %w", candidate.Key, err)
				}
			}
			modelIDs = append(modelIDs, id)
		}
		return application.PresetConnection{ProviderID: providerID, ModelIDs: modelIDs, Config: application.ConnectionConfig{ID: configID, ProviderID: providerID, PresetVersionID: input.VersionID, Version: 1, Config: config}}, nil
	})
}

// AuthorizeDevelopmentTrial reuses the current platform-role and epoch checks.
func (s *Store) AuthorizeDevelopmentTrial(ctx context.Context, actor identityapp.Principal) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return s.requirePlatformAdmin(tx, actor) })
}
