package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/pricing"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Store manages PostgreSQL persistence for the unified AI Gateway tables via GORM.
type Store struct {
	db          *gorm.DB
	keyring     *gwcrypto.Keyring
	publication func(context.Context, *gorm.DB, uuid.UUID) (model.PublishedTerms, error)
}

// WithPublication connects admin reads to the execution admission contract.
func (s *Store) WithPublication(lookup func(context.Context, *gorm.DB, uuid.UUID) (model.PublishedTerms, error)) *Store {
	s.publication = lookup
	return s
}

// NewStore creates a unified gateway PostgreSQL store.
func NewStore(db *gorm.DB, keyring *gwcrypto.Keyring) *Store {
	return &Store{db: db, keyring: keyring}
}

// SaveChannelInput carries the one-shot channel + credentials + selected models payload.
type SaveChannelInput struct {
	ID             uuid.UUID                     `json:"id,omitempty"`
	Name           string                        `json:"name"`
	PresetID       string                        `json:"preset_id"`
	APIFormat      model.APIFormat               `json:"api_format"`
	BaseURL        string                        `json:"base_url"`
	LogoAssetID    *uuid.UUID                    `json:"logo_asset_id,omitempty"`
	Enabled        *bool                         `json:"enabled,omitempty"`
	SortOrder      int                           `json:"sort_order"`
	Headers        map[string]string             `json:"headers,omitempty"`
	RetiredModels  []string                      `json:"retired_models,omitempty"`
	ExtraConfig    map[string]any                `json:"extra_config,omitempty"`
	CredentialName string                        `json:"credential_name,omitempty"`
	APIKey         string                        `json:"api_key,omitempty"`
	AccessKeyID    string                        `json:"access_key_id,omitempty"`
	SecretKey      string                        `json:"secret_key,omitempty"`
	QuotaGroup     string                        `json:"quota_group,omitempty"`
	MaxConcurrency int                           `json:"max_concurrency,omitempty"`
	RPMLimit       int                           `json:"rpm_limit,omitempty"`
	SelectedModels []model.ChannelModelSelection `json:"selected_models"`
}

// ListChannels returns all non-deleted channels with masked credentials and active selected models.
func (s *Store) ListChannels(ctx context.Context) ([]model.Channel, error) {
	var rows []channelRecord
	if err := s.db.WithContext(ctx).
		Where("deleted_at IS NULL").
		Order("sort_order ASC, created_at ASC").
		Find(&rows).Error; err != nil {
		return nil, err
	}

	channels := make([]model.Channel, 0, len(rows))
	idxByID := make(map[uuid.UUID]int, len(rows))
	for _, r := range rows {
		ch := model.Channel{
			ID:          r.ID,
			Slug:        r.Slug,
			Name:        r.Name,
			PresetID:    r.PresetID,
			APIFormat:   model.APIFormat(r.APIFormat),
			BaseURL:     r.BaseURL,
			LogoAssetID: r.LogoAssetID,
			Enabled:     r.Enabled,
			SortOrder:   r.SortOrder,
			CreatedAt:   r.CreatedAt,
			UpdatedAt:   r.UpdatedAt,
		}
		_ = json.Unmarshal(r.HeadersJSON, &ch.Headers)
		_ = json.Unmarshal(r.RetiredModelsJSON, &ch.RetiredModels)
		_ = json.Unmarshal(r.ExtraConfig, &ch.ExtraConfig)
		idxByID[ch.ID] = len(channels)
		channels = append(channels, ch)
	}
	if len(channels) == 0 {
		return channels, nil
	}

	// Load credentials (masked only; ciphertext never serialized to JSON).
	var creds []channelCredentialRecord
	if err := s.db.WithContext(ctx).
		Omit("ciphertext").
		Order("created_at ASC").
		Find(&creds).Error; err != nil {
		return nil, err
	}
	for _, cr := range creds {
		if idx, ok := idxByID[cr.ChannelID]; ok {
			channels[idx].Credentials = append(channels[idx].Credentials, model.Credential{
				ID:             cr.ID,
				ChannelID:      cr.ChannelID,
				Name:           cr.Name,
				KeyLast4:       cr.KeyLast4,
				KeyFingerprint: cr.KeyFingerprint,
				KeyID:          cr.KeyID,
				QuotaGroup:     cr.QuotaGroup,
				MaxConcurrency: cr.MaxConcurrency,
				RPMLimit:       cr.RPMLimit,
				Weight:         cr.Weight,
				State:          model.CredentialState(cr.State),
				LastVerifiedAt: cr.LastVerifiedAt,
				CreatedAt:      cr.CreatedAt,
				UpdatedAt:      cr.UpdatedAt,
			})
		}
	}

	// Load selected routes per channel for edit dialog hydration.
	var routes []struct {
		ChannelID       uuid.UUID
		UpstreamModelID string
		LogicalCode     string
		DisplayName     string
		Capability      string
		Protocol        string
		Enabled         bool
		Priority        int
		Weight          int
		VariantsJSON    []byte
		PurchaseJSON    []byte
	}
	if err := s.db.WithContext(ctx).
		Table("ai.logical_model_route AS r").
		Select(
			"r.channel_id", "r.upstream_model_id", "m.code AS logical_code", "m.name AS display_name",
			"m.capability", "r.protocol", "r.enabled", "r.priority", "r.weight",
			"r.variants_json", "r.purchase_price_json AS purchase_json",
		).
		Joins("JOIN ai.logical_model_revision rev ON rev.id = r.revision_id").
		Joins("JOIN ai.logical_model m ON m.active_revision_id = rev.id AND m.archived_at IS NULL").
		Where("r.upstream_delisted = ?", false).
		Order("r.priority ASC, r.upstream_model_id ASC").
		Scan(&routes).Error; err != nil {
		return nil, err
	}
	for _, rt := range routes {
		if idx, ok := idxByID[rt.ChannelID]; ok {
			sel := model.ChannelModelSelection{
				UpstreamModelID: rt.UpstreamModelID,
				LogicalCode:     rt.LogicalCode,
				DisplayName:     rt.DisplayName,
				Capability:      model.Capability(rt.Capability),
				Protocol:        model.Protocol(rt.Protocol),
				Enabled:         rt.Enabled,
				Priority:        rt.Priority,
				Weight:          rt.Weight,
			}
			_ = json.Unmarshal(rt.VariantsJSON, &sel.Variants)
			var pp model.PriceSpec
			if json.Unmarshal(rt.PurchaseJSON, &pp) == nil && (pp.InputPerMillion > 0 || pp.OutputPerMillion > 0 || pp.PerImage > 0 || pp.PerSecond > 0 || pp.PerRequest > 0) {
				sel.PurchasePrice = &pp
			}
			channels[idx].SelectedModels = append(channels[idx].SelectedModels, sel)
			if rt.Enabled {
				channels[idx].ModelCount++
			}
		}
	}

	return channels, nil
}

// GetChannelSecret unseals the active primary credential for a stored channel (used for re-fetching models).
func (s *Store) GetChannelSecret(ctx context.Context, channelID uuid.UUID) (model.Channel, model.CredentialSecret, error) {
	var row struct {
		ID          uuid.UUID
		Name        string
		PresetID    string
		APIFormat   string
		BaseURL     string
		HeadersJSON []byte
		ExtraConfig []byte
		CredID      uuid.UUID
		KeyID       string
		Ciphertext  []byte
	}
	q := s.db.WithContext(ctx).
		Table("ai.channel AS ch").
		Select(
			"ch.id", "ch.name", "ch.preset_id", "ch.api_format", "ch.base_url",
			"ch.headers_json", "ch.extra_config",
			"cr.id AS cred_id", "cr.key_id", "cr.ciphertext",
		).
		Joins("JOIN ai.channel_credential cr ON cr.channel_id = ch.id AND cr.state = ?", string(model.CredentialActive)).
		Where("ch.id = ? AND ch.deleted_at IS NULL", channelID).
		Order("cr.weight DESC, cr.created_at ASC").
		Limit(1).
		Scan(&row)
	if q.Error != nil {
		return model.Channel{}, model.CredentialSecret{}, q.Error
	}
	if q.RowsAffected == 0 {
		return model.Channel{}, model.CredentialSecret{}, model.ErrNotFound
	}
	secret, err := s.keyring.Unseal(row.KeyID, row.ID, row.CredID, row.Ciphertext)
	if err != nil {
		return model.Channel{}, model.CredentialSecret{}, err
	}
	ch := model.Channel{
		ID:        row.ID,
		Name:      row.Name,
		PresetID:  row.PresetID,
		APIFormat: model.APIFormat(row.APIFormat),
		BaseURL:   row.BaseURL,
	}
	_ = json.Unmarshal(row.HeadersJSON, &ch.Headers)
	_ = json.Unmarshal(row.ExtraConfig, &ch.ExtraConfig)
	return ch, secret, nil
}

// SaveChannel atomically creates or updates a Channel, seals any new credential,
// and syncs all selected models into logical_model + revision + route.
func (s *Store) SaveChannel(ctx context.Context, in SaveChannelInput) (model.Channel, error) {
	preset, hasPreset := FindPreset(in.PresetID)
	presetID := strings.TrimSpace(in.PresetID)
	if presetID == "" {
		presetID = "compatible"
	}
	apiFormat := in.APIFormat
	if apiFormat == "" && hasPreset {
		apiFormat = preset.APIFormat
	}
	if apiFormat == "" {
		apiFormat = model.APIFormatOpenAI
	}
	baseURL := strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	if baseURL == "" && hasPreset {
		baseURL = strings.TrimRight(preset.DefaultBaseURL, "/")
	}
	if baseURL == "" {
		return model.Channel{}, fmt.Errorf("%w: base_url is required", model.ErrInvalid)
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		if hasPreset {
			name = preset.Name
		} else {
			name = baseURL
		}
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	channelID := in.ID
	isCreate := channelID == uuid.Nil
	if isCreate {
		channelID = uuid.New()
	}

	secret := buildSecret(in.APIKey, in.AccessKeyID, in.SecretKey, apiFormat)
	if isCreate && secret.IsEmpty() {
		return model.Channel{}, fmt.Errorf("%w: api_key (or ak/sk) is required when creating a channel", model.ErrInvalid)
	}

	headersJSON := marshalJSONB(nonNilStringMap(in.Headers), "{}")
	retiredJSON := marshalJSONB(nonNilStringSlice(in.RetiredModels), "[]")
	extraJSON := marshalJSONB(nonNilAnyMap(in.ExtraConfig), "{}")
	now := time.Now().UTC()

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if isCreate {
			rec := channelRecord{
				ID:                channelID,
				Slug:              fmt.Sprintf("%s-%s", sanitizeSlug(presetID), channelID.String()[:8]),
				Name:              name,
				PresetID:          presetID,
				APIFormat:         string(apiFormat),
				BaseURL:           baseURL,
				LogoAssetID:       in.LogoAssetID,
				Enabled:           enabled,
				SortOrder:         in.SortOrder,
				HeadersJSON:       headersJSON,
				RetiredModelsJSON: retiredJSON,
				ExtraConfig:       extraJSON,
				CreatedAt:         now,
				UpdatedAt:         now,
			}
			if err := tx.Create(&rec).Error; err != nil {
				return err
			}
		} else {
			updates := map[string]any{
				"name":                name,
				"preset_id":           presetID,
				"api_format":          string(apiFormat),
				"base_url":            baseURL,
				"enabled":             enabled,
				"sort_order":          in.SortOrder,
				"headers_json":        headersJSON,
				"retired_models_json": retiredJSON,
				"extra_config":        extraJSON,
				"updated_at":          now,
			}
			if in.LogoAssetID != nil {
				updates["logo_asset_id"] = in.LogoAssetID
			}
			q := tx.Model(&channelRecord{}).
				Where("id = ? AND deleted_at IS NULL", channelID).
				Updates(updates)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected == 0 {
				return model.ErrNotFound
			}
		}

		if !secret.IsEmpty() {
			if err := s.insertCredentialTx(tx, channelID, CredentialInput{
				Name:           in.CredentialName,
				Secret:         secret,
				QuotaGroup:     in.QuotaGroup,
				MaxConcurrency: in.MaxConcurrency,
				RPMLimit:       in.RPMLimit,
				Weight:         100,
			}, false); err != nil {
				return err
			}
		}

		if in.SelectedModels != nil {
			keepUpstream := make(map[string]bool, len(in.SelectedModels))
			for _, sel := range in.SelectedModels {
				upID := strings.TrimSpace(sel.UpstreamModelID)
				if upID == "" {
					continue
				}
				keepUpstream[upID] = true
				if err := s.upsertChannelModelRouteTx(tx, channelID, presetID, apiFormat, sel); err != nil {
					return err
				}
			}
			var existing []logicalModelRouteRecord
			if err := tx.Select("id", "upstream_model_id").
				Where("channel_id = ? AND enabled = ?", channelID, true).
				Find(&existing).Error; err != nil {
				return err
			}
			var disableIDs []uuid.UUID
			for _, ex := range existing {
				if !keepUpstream[ex.UpstreamModelID] {
					disableIDs = append(disableIDs, ex.ID)
				}
			}
			if len(disableIDs) > 0 {
				if err := tx.Model(&logicalModelRouteRecord{}).
					Where("id IN ?", disableIDs).
					Updates(map[string]any{"enabled": false, "updated_at": now}).Error; err != nil {
					return err
				}
			}
		}

		return nil
	})
	if err != nil {
		return model.Channel{}, err
	}

	channels, err := s.ListChannels(ctx)
	if err != nil {
		return model.Channel{}, err
	}
	for _, ch := range channels {
		if ch.ID == channelID {
			return ch, nil
		}
	}
	return model.Channel{}, model.ErrNotFound
}

// DeleteChannel soft-deletes a channel and disables its credentials and routes.
func (s *Store) DeleteChannel(ctx context.Context, channelID uuid.UUID) error {
	now := time.Now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := tx.Model(&channelRecord{}).
			Where("id = ? AND deleted_at IS NULL", channelID).
			Updates(map[string]any{
				"enabled":    false,
				"deleted_at": now,
				"updated_at": now,
			})
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return model.ErrNotFound
		}
		if err := tx.Model(&channelCredentialRecord{}).
			Where("channel_id = ?", channelID).
			Updates(map[string]any{
				"state":      string(model.CredentialDisabled),
				"updated_at": now,
			}).Error; err != nil {
			return err
		}
		return tx.Model(&logicalModelRouteRecord{}).
			Where("channel_id = ?", channelID).
			Updates(map[string]any{
				"enabled":    false,
				"updated_at": now,
			}).Error
	})
}

// CredentialInput defines a credential creation or rotation request.
type CredentialInput struct {
	Name           string                 `json:"name"`
	Secret         model.CredentialSecret `json:"-"`
	QuotaGroup     string                 `json:"quota_group"`
	MaxConcurrency int                    `json:"max_concurrency"`
	RPMLimit       int                    `json:"rpm_limit"`
	Weight         int                    `json:"weight"`
}

// AddCredential appends a new active key to an existing channel (multi-key pool).
// If rotateFrom is non-nil, the previous key is transitioned to 'draining' in the same transaction.
func (s *Store) AddCredential(ctx context.Context, channelID uuid.UUID, in CredentialInput, rotateFrom *uuid.UUID) (model.Credential, error) {
	if in.Secret.IsEmpty() {
		return model.Credential{}, fmt.Errorf("%w: credential secret is required", model.ErrInvalid)
	}
	var createdID uuid.UUID
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var exists int64
		if err := tx.Model(&channelRecord{}).
			Where("id = ? AND deleted_at IS NULL", channelID).
			Count(&exists).Error; err != nil {
			return err
		}
		if exists == 0 {
			return model.ErrNotFound
		}
		credID := uuid.New()
		createdID = credID
		if err := s.insertCredentialWithIDTx(tx, channelID, credID, in); err != nil {
			return err
		}
		if rotateFrom != nil && *rotateFrom != uuid.Nil {
			if err := tx.Model(&channelCredentialRecord{}).
				Where("id = ? AND channel_id = ?", *rotateFrom, channelID).
				Updates(map[string]any{
					"state":      string(model.CredentialDraining),
					"updated_at": time.Now().UTC(),
				}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return model.Credential{}, err
	}

	var rec channelCredentialRecord
	if err := s.db.WithContext(ctx).
		Omit("ciphertext").
		Where("id = ?", createdID).
		Take(&rec).Error; err != nil {
		return model.Credential{}, err
	}
	return model.Credential{
		ID:             rec.ID,
		ChannelID:      rec.ChannelID,
		Name:           rec.Name,
		KeyLast4:       rec.KeyLast4,
		KeyFingerprint: rec.KeyFingerprint,
		KeyID:          rec.KeyID,
		QuotaGroup:     rec.QuotaGroup,
		MaxConcurrency: rec.MaxConcurrency,
		RPMLimit:       rec.RPMLimit,
		Weight:         rec.Weight,
		State:          model.CredentialState(rec.State),
		LastVerifiedAt: rec.LastVerifiedAt,
		CreatedAt:      rec.CreatedAt,
		UpdatedAt:      rec.UpdatedAt,
	}, nil
}

// UpdateCredential updates mutable settings (name, state, weight, concurrency, rpm, quota_group) on a key.
func (s *Store) UpdateCredential(ctx context.Context, channelID, credID uuid.UUID, name string, state model.CredentialState, weight, maxConc, rpm int, quotaGroup string) error {
	if state != "" && state != model.CredentialActive && state != model.CredentialDraining && state != model.CredentialDisabled {
		return fmt.Errorf("%w: invalid credential state %q", model.ErrInvalid, state)
	}
	updates := map[string]any{"updated_at": time.Now().UTC()}
	if name != "" {
		updates["name"] = name
	}
	if state != "" {
		updates["state"] = string(state)
	}
	if weight > 0 {
		updates["weight"] = weight
	}
	if maxConc > 0 {
		updates["max_concurrency"] = maxConc
	}
	if rpm > 0 {
		updates["rpm_limit"] = rpm
	}
	if quotaGroup != "" {
		updates["quota_group"] = quotaGroup
	}
	q := s.db.WithContext(ctx).
		Model(&channelCredentialRecord{}).
		Where("id = ? AND channel_id = ?", credID, channelID).
		Updates(updates)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 {
		return model.ErrNotFound
	}
	return nil
}

// ListLogicalModels returns all active logical models with their routes (1 row per logical model).
func (s *Store) ListLogicalModels(ctx context.Context, onlyAvailable bool) ([]model.LogicalModel, error) {
	return s.loadLogicalModels(ctx, s.logicalModels(ctx), onlyAvailable)
}

func (s *Store) loadLogicalModels(ctx context.Context, query *gorm.DB, onlyAvailable bool) ([]model.LogicalModel, error) {
	var rows []struct {
		ID               uuid.UUID
		Code             string
		Name             string
		Icon             string
		Description      string
		Capability       string
		Enabled          bool
		SortOrder        int
		ActiveRevisionID *uuid.UUID
		CurrentReleaseID *uuid.UUID
		LegacyJSON       []byte
		PricingMode      string
		SaleMultiplier   *string
		SalePriceJSON    []byte
		SaleTariffJSON   []byte
		PricingReady     bool
		CapSpecJSON      []byte
		DefaultOptsJSON  []byte
		CreatedAt        time.Time
		UpdatedAt        time.Time
	}
	err := query.
		Select(
			"m.id", "m.code", "m.name", "m.icon", "m.description", "m.capability", "m.enabled", "m.sort_order",
			"m.active_revision_id", "m.current_release_id", "m.legacy_model_ids_json AS legacy_json", "m.pricing_mode",
			"m.sale_multiplier::text AS sale_multiplier",
			"m.sale_price_json", "m.sale_tariff_json", "m.pricing_ready",
			"COALESCE(rev.capability_spec_json, '{}'::jsonb) AS cap_spec_json",
			"COALESCE(rev.default_options_json, '{}'::jsonb) AS default_opts_json",
			"m.created_at", "m.updated_at",
		).
		Joins("LEFT JOIN ai.logical_model_revision rev ON rev.id = m.active_revision_id").
		Order("m.sort_order ASC, m.code ASC, m.id ASC").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}

	models := make([]model.LogicalModel, 0, len(rows))
	idxByRev := make(map[uuid.UUID]int, len(rows))
	for _, r := range rows {
		mode := model.PricingMode(r.PricingMode)
		if mode == "" {
			mode = model.PricingCatalogDefault
		}
		lm := model.LogicalModel{
			ID:               r.ID,
			Code:             r.Code,
			Name:             r.Name,
			Icon:             r.Icon,
			Description:      r.Description,
			Capability:       model.Capability(r.Capability),
			Enabled:          r.Enabled,
			SortOrder:        r.SortOrder,
			ActiveRevisionID: r.ActiveRevisionID,
			PricingMode:      mode,
			PricingReady:     r.PricingReady,
			CreatedAt:        r.CreatedAt,
			UpdatedAt:        r.UpdatedAt,
		}
		if r.SaleMultiplier != nil {
			lm.SaleMultiplier = trimDecimalString(*r.SaleMultiplier)
		}
		_ = json.Unmarshal(r.LegacyJSON, &lm.LegacyModelIDs)
		_ = json.Unmarshal(r.CapSpecJSON, &lm.CapabilitySpec)
		_ = json.Unmarshal(r.DefaultOptsJSON, &lm.DefaultOptions)
		var sp model.PriceSpec
		if json.Unmarshal(r.SalePriceJSON, &sp) == nil && (sp.InputPerMillion > 0 || sp.OutputPerMillion > 0 || sp.PerImage > 0 || sp.PerSecond > 0 || sp.PerRequest > 0 || sp.Per1KChars > 0) {
			lm.SalePrice = &sp
		}
		var st model.TariffSpec
		if len(r.SaleTariffJSON) > 2 && json.Unmarshal(r.SaleTariffJSON, &st) == nil && st.Kind != "" {
			if lm.SaleMultiplier != "" && st.Multiplier == "" {
				st.Multiplier = lm.SaleMultiplier
			}
			lm.SaleTariff = &st
		} else if lm.SalePrice != nil {
			lm.SaleTariff = TariffFromPriceSpec(lm.Capability, lm.SalePrice)
			if lm.SaleTariff != nil && lm.SaleMultiplier != "" {
				lm.SaleTariff.Multiplier = lm.SaleMultiplier
			}
		}
		if r.ActiveRevisionID != nil {
			idxByRev[*r.ActiveRevisionID] = len(models)
		}
		models = append(models, lm)
	}

	if len(models) == 0 {
		return models, nil
	}
	revIDs := make([]uuid.UUID, 0, len(idxByRev))
	for id := range idxByRev {
		revIDs = append(revIDs, id)
	}
	// Count active credentials per channel in one GORM query.
	var credCounts []struct {
		ChannelID   uuid.UUID
		ActiveCreds int
	}
	if err := s.db.WithContext(ctx).
		Model(&channelCredentialRecord{}).
		Select("channel_id, count(*) AS active_creds").
		Where("state = ?", string(model.CredentialActive)).
		Where("channel_id IN (?)", s.db.WithContext(ctx).Model(&logicalModelRouteRecord{}).Select("channel_id").Where("revision_id IN ?", revIDs)).
		Group("channel_id").
		Scan(&credCounts).Error; err != nil {
		return nil, err
	}
	activeCredsByChannel := make(map[uuid.UUID]int, len(credCounts))
	for _, cc := range credCounts {
		activeCredsByChannel[cc.ChannelID] = cc.ActiveCreds
	}

	// Load all non-delisted routes for active revisions.
	var rRows []struct {
		ID                            uuid.UUID
		RevisionID                    uuid.UUID
		ChannelID                     uuid.UUID
		ChannelName                   string
		ChannelPresetID               string
		ChannelAPIFormat              string
		ChannelBaseURL                string
		ChannelEnabled                bool
		UpstreamModelID               string
		Protocol                      string
		VariantsJSON                  []byte
		Priority                      int
		Weight                        int
		Enabled                       bool
		UpstreamDelisted              bool
		PurchaseJSON                  []byte
		CanReviewText, CanReviewMedia bool
		ReviewCurrency                string
		CreatedAt                     time.Time
		UpdatedAt                     time.Time
	}
	err = s.db.WithContext(ctx).
		Table("ai.logical_model_route AS r").
		Select(
			"dt.route_id IS NOT NULL AS can_review_text", "dm.route_id IS NOT NULL AS can_review_media", "coalesce(dt.currency,dm.currency,'') AS review_currency", "r.id", "r.revision_id", "r.channel_id",
			"ch.name AS channel_name", "ch.preset_id AS channel_preset_id",
			"ch.api_format AS channel_api_format", "ch.base_url AS channel_base_url",
			"(ch.enabled AND ch.deleted_at IS NULL) AS channel_enabled",
			"r.upstream_model_id", "r.protocol", "r.variants_json", "r.priority", "r.weight",
			"r.enabled", "r.upstream_delisted", "r.purchase_price_json AS purchase_json",
			"r.created_at", "r.updated_at",
		).
		Joins("JOIN ai.channel ch ON ch.id = r.channel_id AND ch.deleted_at IS NULL").
		Joins("LEFT JOIN ai.direct_text_candidate dt ON dt.route_id=r.id").Joins("LEFT JOIN ai.direct_media_candidate dm ON dm.route_id=r.id").Where("r.revision_id IN ? AND r.upstream_delisted = ?", revIDs, false).
		Order("r.priority ASC, r.weight DESC, r.created_at ASC").
		Scan(&rRows).Error
	if err != nil {
		return nil, err
	}

	for _, rr := range rRows {
		idx, ok := idxByRev[rr.RevisionID]
		if !ok {
			continue
		}
		activeCreds := activeCredsByChannel[rr.ChannelID]
		rt := model.LogicalModelRoute{
			ID:                  rr.ID,
			CanReviewText:       rr.CanReviewText,
			CanReviewMedia:      rr.CanReviewMedia,
			ReviewCurrency:      rr.ReviewCurrency,
			RevisionID:          rr.RevisionID,
			ChannelID:           rr.ChannelID,
			ChannelName:         rr.ChannelName,
			ChannelPresetID:     rr.ChannelPresetID,
			ChannelAPIFormat:    model.APIFormat(rr.ChannelAPIFormat),
			ChannelBaseURL:      rr.ChannelBaseURL,
			ChannelEnabled:      rr.ChannelEnabled,
			HasActiveCredential: activeCreds > 0,
			UpstreamModelID:     rr.UpstreamModelID,
			Protocol:            model.Protocol(rr.Protocol),
			Priority:            rr.Priority,
			Weight:              rr.Weight,
			Enabled:             rr.Enabled,
			UpstreamDelisted:    rr.UpstreamDelisted,
			CreatedAt:           rr.CreatedAt,
			UpdatedAt:           rr.UpdatedAt,
		}
		_ = json.Unmarshal(rr.VariantsJSON, &rt.Variants)
		var pp model.PriceSpec
		if json.Unmarshal(rr.PurchaseJSON, &pp) == nil && (pp.InputPerMillion > 0 || pp.OutputPerMillion > 0 || pp.PerImage > 0 || pp.PerSecond > 0 || pp.PerRequest > 0) {
			rt.PurchasePrice = &pp
		}

		models[idx].ConfiguredRoutes = append(models[idx].ConfiguredRoutes, rt)
		if rt.Enabled && rt.ChannelEnabled && activeCreds > 0 && !rt.UpstreamDelisted {
			models[idx].ActiveRoutes = append(models[idx].ActiveRoutes, rt)
		}
	}

	for i := range models {
		m := &models[i]
		if err := s.resolveModelPricing(ctx, m, rows[i].CurrentReleaseID); err != nil {
			return nil, err
		}
		switch {
		case len(m.ActiveRoutes) == 0:
			m.Status = "no_route"
			m.ToggleBlockedReason = "请先绑定有效渠道与密钥"
			m.Available = false
		case rows[i].CurrentReleaseID != nil && !m.Enabled:
			m.Status = "disabled"
			m.CreditSummary = "已停用"
		case !m.PricingReady:
			m.Status = "pending_pricing"
			m.ToggleBlockedReason = "请先在路由与定价中配置积分单价"
			if rows[i].CurrentReleaseID != nil {
				m.ToggleBlockedReason = "请重新核验发布配置"
			}
			m.Available = false
		case !m.Enabled:
			m.Status = "disabled"
			m.Available = false
		default:
			m.Status = "active"
			m.Available = true
		}
		if m.Available {
			m.Routes = m.ActiveRoutes
		}
		if onlyAvailable {
			m.PublishedTerms = model.PublishedTerms{}
			m.ActiveRoutes = nil
			m.ConfiguredRoutes = nil
			for j := range m.Routes {
				m.Routes[j].PurchasePrice = nil
			}
			continue
		}
		if m.AdminSummary != "" {
			m.CreditSummary = m.AdminSummary
		}
		m.CanToggle = m.ToggleBlockedReason == ""
		m.EnableSkipReason, m.DisableSkipReason = m.ToggleBlockedReason, m.ToggleBlockedReason
		if m.CanToggle {
			if m.Enabled {
				m.EnableSkipReason = "已启用"
			} else {
				m.DisableSkipReason = "已停用"
			}
		}
	}

	if onlyAvailable {
		filtered := make([]model.LogicalModel, 0, len(models))
		for _, m := range models {
			if m.Available {
				filtered = append(filtered, m)
			}
		}
		return filtered, nil
	}
	return models, nil
}

// resolveModelPricing never falls back to a catalog price for an existing release.
func (s *Store) resolveModelPricing(ctx context.Context, m *model.LogicalModel, release *uuid.UUID) error {
	if release == nil {
		for _, route := range m.ConfiguredRoutes {
			if route.CanReviewText || route.CanReviewMedia {
				m.PricingReady = false
				m.SalePrice, m.SaleTariff = nil, nil
				m.CreditSummary = "待核价"
				return nil
			}
		}
		m.PricingReady = pricing.IsPricingReady(m.PricingMode, m.SaleTariff)
		m.CreditSummary = pricing.FormatPriceSummary(m.PricingMode, m.SaleTariff)
		return nil
	}
	m.PricingReady = false
	m.SalePrice, m.SaleTariff = nil, nil
	m.CreditSummary = "发布待核验"
	if !m.Enabled || s.publication == nil || len(m.ActiveRoutes) == 0 {
		return nil
	}
	terms, err := s.publication(ctx, s.db, *release)
	if err != nil {
		return err
	}
	for _, route := range m.ActiveRoutes {
		if route.ID != terms.RouteID() {
			continue
		}
		m.PublishedTerms = terms
		if chat := terms.PublishedChat; chat != nil {
			m.CreditSummary = pricing.FormatPriceSummary(model.PricingCustom, &model.TariffSpec{Kind: model.TariffToken, Currency: "CNY", InputPerMillion: chat.Sale.Input, OutputPerMillion: chat.Sale.Output})
		} else if media := terms.PublishedMedia; media != nil {
			m.CreditSummary = fmt.Sprintf("按规格计费（%d 项）", len(media.Rates))
		}
		m.ActiveRoutes = []model.LogicalModelRoute{route}
		m.PricingReady = true
		break
	}
	return nil
}

// UpdateLogicalModelInput carries admin updates to a logical model (Switch, pricing, route priorities).
type UpdateLogicalModelInput struct {
	Name           *string            `json:"name,omitempty"`
	Description    *string            `json:"description,omitempty"`
	Enabled        *bool              `json:"enabled,omitempty"`
	SortOrder      *int               `json:"sort_order,omitempty"`
	PricingMode    *model.PricingMode `json:"pricing_mode,omitempty"`
	SaleMultiplier *string            `json:"sale_multiplier,omitempty"`
	SaleTariff     *model.TariffSpec  `json:"sale_tariff,omitempty"`
	SalePrice      *model.PriceSpec   `json:"sale_price,omitempty"`
	DefaultOptions map[string]any     `json:"default_options,omitempty"`
	Routes         []RoutePatchInput  `json:"routes,omitempty"`
}

// RoutePatchInput updates an individual route's priority, weight, enabled flag, or SKU variants.
type RoutePatchInput struct {
	ID            uuid.UUID                   `json:"id"`
	Priority      int                         `json:"priority"`
	Weight        int                         `json:"weight"`
	Enabled       bool                        `json:"enabled"`
	Variants      []model.ChannelModelVariant `json:"variants,omitempty"`
	PurchasePrice *model.PriceSpec            `json:"purchase_price,omitempty"`
}

// UpdateLogicalModel updates logical model metadata, global Switch, unified pricing, and route ordering.
func (s *Store) UpdateLogicalModel(ctx context.Context, modelID uuid.UUID, in UpdateLogicalModelInput) error {
	now := time.Now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var lmRec logicalModelRecord
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND archived_at IS NULL", modelID).
			Take(&lmRec).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return model.ErrNotFound
			}
			return err
		}
		if lmRec.ActiveRevisionID == nil {
			return model.ErrNotFound
		}
		activeRevID := *lmRec.ActiveRevisionID

		updates := map[string]any{"updated_at": now}
		if in.Name != nil {
			updates["name"] = strings.TrimSpace(*in.Name)
		}
		if in.Description != nil {
			updates["description"] = strings.TrimSpace(*in.Description)
		}
		if in.Enabled != nil {
			updates["enabled"] = *in.Enabled
		}
		if in.SortOrder != nil {
			updates["sort_order"] = *in.SortOrder
		}

		pricingChanged := in.PricingMode != nil || in.SaleMultiplier != nil || in.SaleTariff != nil || in.SalePrice != nil
		if lmRec.CurrentReleaseID != nil && (pricingChanged || len(in.Routes) > 0) {
			return fmt.Errorf("%w: update pricing and routes through publication", model.ErrInvalid)
		}
		if pricingChanged {
			var reviewable int64
			for _, view := range []string{"ai.direct_text_candidate", "ai.direct_media_candidate"} {
				if err := tx.Table(view).Where("model_id = ?", lmRec.ID).Count(&reviewable).Error; err != nil {
					return err
				}
				if reviewable > 0 {
					return fmt.Errorf("%w: confirm reviewed prices through publication", model.ErrInvalid)
				}
			}
			effMode := model.PricingMode(lmRec.PricingMode)
			if in.PricingMode != nil {
				effMode = *in.PricingMode
			}
			var effTariff *model.TariffSpec
			switch {
			case in.SaleTariff != nil:
				effTariff = in.SaleTariff
			case in.SalePrice != nil:
				effTariff = TariffFromPriceSpec(model.Capability(lmRec.Capability), in.SalePrice)
			case len(lmRec.SaleTariffJSON) > 2:
				var existing model.TariffSpec
				if json.Unmarshal(lmRec.SaleTariffJSON, &existing) == nil && existing.Kind != "" {
					effTariff = &existing
				}
			}
			if in.SaleMultiplier != nil {
				multStr := strings.TrimSpace(*in.SaleMultiplier)
				if effTariff != nil {
					effTariff.Multiplier = multStr
				}
				if multStr == "" {
					updates["sale_multiplier"] = nil
				} else {
					updates["sale_multiplier"] = multStr
				}
			}
			updates["pricing_mode"] = string(effMode)
			updates["sale_tariff_json"] = marshalJSONB(effTariff, "{}")
			updates["pricing_ready"] = pricing.IsPricingReady(effMode, effTariff)
		}
		if in.SalePrice != nil {
			updates["sale_price_json"] = marshalJSONB(in.SalePrice, "{}")
		}
		if len(updates) > 1 {
			if err := tx.Model(&logicalModelRecord{}).Where("id = ?", modelID).Updates(updates).Error; err != nil {
				return err
			}
		}

		if in.DefaultOptions != nil {
			if err := tx.Model(&logicalModelRevisionRecord{}).
				Where("id = ?", activeRevID).
				Update("default_options_json", marshalJSONB(in.DefaultOptions, "{}")).Error; err != nil {
				return err
			}
		}

		for _, rp := range in.Routes {
			w := rp.Weight
			if w <= 0 {
				w = 100
			}
			routeUpdates := map[string]any{
				"priority":      rp.Priority,
				"weight":        w,
				"enabled":       rp.Enabled,
				"variants_json": marshalJSONB(nonNilVariants(rp.Variants), "[]"),
				"updated_at":    now,
			}
			if rp.PurchasePrice != nil {
				routeUpdates["purchase_price_json"] = marshalJSONB(rp.PurchasePrice, "{}")
			}
			if err := tx.Model(&logicalModelRouteRecord{}).
				Where("id = ? AND revision_id = ?", rp.ID, activeRevID).
				Updates(routeUpdates).Error; err != nil {
				return err
			}
		}
		// Validate the resulting route and price under the same lock, including combined edits.
		if in.Enabled != nil && *in.Enabled {
			return s.validateEnabledModels(ctx, tx, []uuid.UUID{modelID})
		}
		return nil
	})
}

// AddModelRouteInput binds an existing supplier channel as a route/pool for a logical model.
type AddModelRouteInput struct {
	ChannelID       uuid.UUID      `json:"channel_id"`
	UpstreamModelID string         `json:"upstream_model_id"`
	Protocol        model.Protocol `json:"protocol,omitempty"`
	Priority        int            `json:"priority"`
	Weight          int            `json:"weight"`
	Enabled         *bool          `json:"enabled,omitempty"`
}

// AddModelRoute adds or re-activates a channel route on a logical model's active revision.
func (s *Store) AddModelRoute(ctx context.Context, modelID uuid.UUID, in AddModelRouteInput) (model.LogicalModelRoute, error) {
	if in.ChannelID == uuid.Nil {
		return model.LogicalModelRoute{}, fmt.Errorf("%w: channel_id is required", model.ErrInvalid)
	}
	upID := strings.TrimSpace(in.UpstreamModelID)
	if upID == "" {
		return model.LogicalModelRoute{}, fmt.Errorf("%w: upstream_model_id is required", model.ErrInvalid)
	}
	if in.Priority < 0 {
		in.Priority = 0
	}
	weight := in.Weight
	if weight <= 0 {
		weight = 100
	}
	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	var savedRoute logicalModelRouteRecord
	var chRec channelRecord
	now := time.Now().UTC()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var lmRec logicalModelRecord
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND archived_at IS NULL", modelID).
			Take(&lmRec).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return model.ErrNotFound
			}
			return err
		}
		if lmRec.ActiveRevisionID == nil {
			return model.ErrNotFound
		}

		if err := tx.Where("id = ? AND deleted_at IS NULL", in.ChannelID).
			Take(&chRec).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return model.ErrNotFound
			}
			return err
		}

		proto := in.Protocol
		if proto == "" {
			proto = DefaultProtocolFor(chRec.PresetID, model.APIFormat(chRec.APIFormat), model.Capability(lmRec.Capability))
		}

		rec := logicalModelRouteRecord{
			ID:                uuid.New(),
			RevisionID:        *lmRec.ActiveRevisionID,
			ChannelID:         in.ChannelID,
			UpstreamModelID:   upID,
			Protocol:          string(proto),
			VariantsJSON:      []byte("[]"),
			Priority:          in.Priority,
			Weight:            weight,
			Enabled:           enabled,
			UpstreamDelisted:  false,
			PurchasePriceJSON: []byte("{}"),
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{
				{Name: "revision_id"},
				{Name: "channel_id"},
				{Name: "upstream_model_id"},
			},
			DoUpdates: clause.Assignments(map[string]any{
				"protocol":          string(proto),
				"priority":          in.Priority,
				"weight":            weight,
				"enabled":           enabled,
				"upstream_delisted": false,
				"updated_at":        now,
			}),
		}).Create(&rec).Error; err != nil {
			return err
		}

		return tx.Where("revision_id = ? AND channel_id = ? AND upstream_model_id = ?", *lmRec.ActiveRevisionID, in.ChannelID, upID).
			Take(&savedRoute).Error
	})
	if err != nil {
		return model.LogicalModelRoute{}, err
	}

	var activeCreds int64
	if err := s.db.WithContext(ctx).
		Model(&channelCredentialRecord{}).
		Where("channel_id = ? AND state = ?", chRec.ID, string(model.CredentialActive)).
		Count(&activeCreds).Error; err != nil {
		return model.LogicalModelRoute{}, err
	}

	return model.LogicalModelRoute{
		ID:                  savedRoute.ID,
		RevisionID:          savedRoute.RevisionID,
		ChannelID:           savedRoute.ChannelID,
		ChannelName:         chRec.Name,
		ChannelPresetID:     chRec.PresetID,
		ChannelAPIFormat:    model.APIFormat(chRec.APIFormat),
		ChannelBaseURL:      chRec.BaseURL,
		ChannelEnabled:      chRec.Enabled && chRec.DeletedAt == nil,
		HasActiveCredential: activeCreds > 0,
		UpstreamModelID:     savedRoute.UpstreamModelID,
		Protocol:            model.Protocol(savedRoute.Protocol),
		Priority:            savedRoute.Priority,
		Weight:              savedRoute.Weight,
		Enabled:             savedRoute.Enabled,
		UpstreamDelisted:    savedRoute.UpstreamDelisted,
		CreatedAt:           savedRoute.CreatedAt,
		UpdatedAt:           savedRoute.UpdatedAt,
	}, nil
}

// DeleteModelRoute removes an unreferenced route from a logical model, or delists it if historical requests reference it.
func (s *Store) DeleteModelRoute(ctx context.Context, modelID, routeID uuid.UUID) error {
	now := time.Now().UTC()
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var lmRec logicalModelRecord
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id = ? AND archived_at IS NULL", modelID).
			Take(&lmRec).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return model.ErrNotFound
			}
			return err
		}
		if lmRec.ActiveRevisionID == nil {
			return model.ErrNotFound
		}
		revID := *lmRec.ActiveRevisionID

		var reqRefs, attRefs int64
		if err := tx.Model(&gatewayRequestRecord{}).Where("route_id = ?", routeID).Count(&reqRefs).Error; err != nil {
			return err
		}
		if err := tx.Model(&gatewayAttemptRecord{}).Where("route_id = ?", routeID).Count(&attRefs).Error; err != nil {
			return err
		}
		if reqRefs+attRefs > 0 {
			q := tx.Model(&logicalModelRouteRecord{}).
				Where("id = ? AND revision_id = ?", routeID, revID).
				Updates(map[string]any{
					"enabled":           false,
					"upstream_delisted": true,
					"updated_at":        now,
				})
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected == 0 {
				return model.ErrNotFound
			}
			return nil
		}
		q := tx.Where("id = ? AND revision_id = ?", routeID, revID).Delete(&logicalModelRouteRecord{})
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return model.ErrNotFound
		}
		return nil
	})
}

// DeleteLogicalModel archives a logical model and disables its active routes without affecting historical billing records.
func (s *Store) DeleteLogicalModel(ctx context.Context, modelID uuid.UUID) error {
	return s.DeleteLogicalModels(ctx, []uuid.UUID{modelID})
}

// DeleteLogicalModels deletes the selected logical models.
func (s *Store) DeleteLogicalModels(ctx context.Context, ids []uuid.UUID) error {
	return s.withLockedModels(ctx, ids, func(tx *gorm.DB, rows []logicalModelRecord) error {
		now := time.Now().UTC()
		var revisions []uuid.UUID
		for _, row := range rows {
			if row.ActiveRevisionID != nil {
				revisions = append(revisions, *row.ActiveRevisionID)
			}
		}
		if err := tx.Model(&logicalModelRecord{}).
			Where("id IN ?", ids).
			Updates(map[string]any{
				"enabled":     false,
				"archived_at": now,
				"updated_at":  now,
			}).Error; err != nil {
			return err
		}
		if len(revisions) > 0 {
			if err := tx.Model(&logicalModelRouteRecord{}).
				Where("revision_id IN ?", revisions).
				Updates(map[string]any{
					"enabled":    false,
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// Candidate pairs one enabled logical model route with one active channel credential.
type Candidate struct {
	Route      model.LogicalModelRoute
	Credential model.Credential
}

// LoadModelCandidates loads a logical model (matching by code or legacy alias) and all active (Route, Credential)
// candidates in a fast read-only query (ZERO FOR UPDATE locks!).
func (s *Store) LoadModelCandidates(ctx context.Context, modelCode string) (model.LogicalModel, []Candidate, error) {
	code := strings.TrimSpace(modelCode)
	if code == "" {
		return model.LogicalModel{}, nil, fmt.Errorf("%w: model is required", model.ErrInvalid)
	}
	var mRow struct {
		ID               uuid.UUID
		Code             string
		Name             string
		Icon             string
		Capability       string
		Enabled          bool
		ActiveRevisionID *uuid.UUID
		PricingMode      string
		SalePriceJSON    []byte
		CapSpecJSON      []byte
		DefaultOptsJSON  []byte
	}
	q := s.db.WithContext(ctx).
		Table("ai.logical_model AS m").
		Select(
			"m.id", "m.code", "m.name", "m.icon", "m.capability", "m.enabled",
			"m.active_revision_id", "m.pricing_mode", "m.sale_price_json",
			"COALESCE(rev.capability_spec_json, '{}'::jsonb) AS cap_spec_json",
			"COALESCE(rev.default_options_json, '{}'::jsonb) AS default_opts_json",
		).
		Joins("LEFT JOIN ai.logical_model_revision rev ON rev.id = m.active_revision_id").
		Where("m.archived_at IS NULL AND m.enabled = ?", true).
		Where("m.enabled AND m.archived_at IS NULL").
		Where("(m.code = ? OR jsonb_exists(m.legacy_model_ids_json, ?))", code, code).
		Order(clause.OrderBy{Expression: gorm.Expr("m.code = ? DESC, m.id", code)}).
		Limit(1).
		Scan(&mRow)
	if q.Error != nil {
		return model.LogicalModel{}, nil, q.Error
	}
	if q.RowsAffected == 0 || mRow.ActiveRevisionID == nil {
		return model.LogicalModel{}, nil, model.ErrNotFound
	}
	lm := model.LogicalModel{
		ID:               mRow.ID,
		Code:             mRow.Code,
		Name:             mRow.Name,
		Icon:             mRow.Icon,
		Capability:       model.Capability(mRow.Capability),
		Enabled:          mRow.Enabled,
		ActiveRevisionID: mRow.ActiveRevisionID,
		PricingMode:      model.PricingMode(mRow.PricingMode),
	}
	_ = json.Unmarshal(mRow.CapSpecJSON, &lm.CapabilitySpec)
	_ = json.Unmarshal(mRow.DefaultOptsJSON, &lm.DefaultOptions)

	var cRows []struct {
		RouteID          uuid.UUID
		ChannelID        uuid.UUID
		ChannelName      string
		ChannelPresetID  string
		ChannelAPIFormat string
		ChannelBaseURL   string
		ChannelHeaders   []byte
		ChannelExtra     []byte
		UpstreamModelID  string
		Protocol         string
		VariantsJSON     []byte
		Priority         int
		RouteWeight      int
		CredID           uuid.UUID
		CredName         string
		KeyLast4         string
		KeyID            string
		Ciphertext       []byte
		QuotaGroup       string
		MaxConcurrency   int
		RPMLimit         int
		CredWeight       int
	}
	err := s.db.WithContext(ctx).
		Table("ai.logical_model_route AS r").
		Select(
			"r.id AS route_id", "ch.id AS channel_id", "ch.name AS channel_name",
			"ch.preset_id AS channel_preset_id", "ch.api_format AS channel_api_format",
			"ch.base_url AS channel_base_url", "ch.headers_json AS channel_headers",
			"ch.extra_config AS channel_extra", "r.upstream_model_id", "r.protocol",
			"r.variants_json", "r.priority", "r.weight AS route_weight",
			"cr.id AS cred_id", "cr.name AS cred_name", "cr.key_last4", "cr.key_id",
			"cr.ciphertext", "cr.quota_group", "cr.max_concurrency", "cr.rpm_limit",
			"cr.weight AS cred_weight",
		).
		Joins("JOIN ai.channel ch ON ch.id = r.channel_id AND ch.enabled = true AND ch.deleted_at IS NULL").
		Joins("JOIN ai.channel_credential cr ON cr.channel_id = ch.id AND cr.state = ?", string(model.CredentialActive)).
		Where("r.revision_id = ? AND r.enabled = ? AND r.upstream_delisted = ?", *mRow.ActiveRevisionID, true, false).
		Order("r.priority ASC, r.weight DESC, cr.weight DESC, r.id, cr.id").
		Scan(&cRows).Error
	if err != nil {
		return model.LogicalModel{}, nil, err
	}

	candidates := make([]Candidate, 0, len(cRows))
	for _, row := range cRows {
		rt := model.LogicalModelRoute{
			ID:               row.RouteID,
			RevisionID:       *mRow.ActiveRevisionID,
			ChannelID:        row.ChannelID,
			ChannelName:      row.ChannelName,
			ChannelPresetID:  row.ChannelPresetID,
			ChannelAPIFormat: model.APIFormat(row.ChannelAPIFormat),
			ChannelBaseURL:   row.ChannelBaseURL,
			ChannelEnabled:   true,
			UpstreamModelID:  row.UpstreamModelID,
			Protocol:         model.Protocol(row.Protocol),
			Priority:         row.Priority,
			Weight:           row.RouteWeight,
			Enabled:          true,
		}
		_ = json.Unmarshal(row.ChannelHeaders, &rt.ChannelHeaders)
		_ = json.Unmarshal(row.ChannelExtra, &rt.ChannelExtra)
		_ = json.Unmarshal(row.VariantsJSON, &rt.Variants)
		cred := model.Credential{
			ID:             row.CredID,
			ChannelID:      row.ChannelID,
			Name:           row.CredName,
			KeyLast4:       row.KeyLast4,
			KeyID:          row.KeyID,
			Ciphertext:     row.Ciphertext,
			QuotaGroup:     row.QuotaGroup,
			MaxConcurrency: row.MaxConcurrency,
			RPMLimit:       row.RPMLimit,
			Weight:         row.CredWeight,
			State:          model.CredentialActive,
		}
		candidates = append(candidates, Candidate{Route: rt, Credential: cred})
	}
	return lm, candidates, nil
}

// UnsealCredential decrypts a stored Credential using the Store's Keyring.
func (s *Store) UnsealCredential(cred model.Credential) (model.CredentialSecret, error) {
	return s.keyring.Unseal(cred.KeyID, cred.ChannelID, cred.ID, cred.Ciphertext)
}

// RecordRequestStart inserts an audit row in ai.gateway_request.
func (s *Store) RecordRequestStart(ctx context.Context, reqID uuid.UUID, scopeID, actorID, projectID, runID *uuid.UUID, origin, idempKey, modelCode string, revID *uuid.UUID, capability model.Capability, stream bool) error {
	now := time.Now().UTC()
	rec := gatewayRequestRecord{
		ID:               reqID,
		ScopeID:          scopeID,
		ActorID:          actorID,
		ProjectID:        projectID,
		RunID:            runID,
		Origin:           origin,
		IdempotencyKey:   idempKey,
		ModelCode:        modelCode,
		RevisionID:       revID,
		Capability:       string(capability),
		Stream:           stream,
		State:            "sending",
		UsageSummaryJSON: []byte("{}"),
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	return s.db.WithContext(ctx).Create(&rec).Error
}

// RecordAttempt inserts or updates an attempt audit record.
func (s *Store) RecordAttempt(ctx context.Context, a model.AttemptRecord) error {
	rec := gatewayAttemptRecord{
		ID:                    a.ID,
		RequestID:             a.RequestID,
		AttemptNo:             a.AttemptNo,
		ChannelID:             a.ChannelID,
		ChannelName:           a.ChannelName,
		RouteID:               a.RouteID,
		CredentialID:          a.CredentialID,
		ResolvedUpstreamModel: a.ResolvedUpstreamModel,
		Protocol:              a.Protocol,
		UpstreamRequestID:     a.UpstreamRequestID,
		UpstreamTaskID:        a.UpstreamTaskID,
		State:                 a.State,
		FailureCode:           a.FailureCode,
		FailureMessage:        a.FailureMessage,
		LatencyMS:             a.LatencyMS,
		TTFTMS:                a.TTFTMS,
		UsageJSON:             marshalJSONB(a.Usage, "{}"),
		PurchaseMicros:        a.PurchaseMicros,
		StartedAt:             a.StartedAt,
		FinishedAt:            a.FinishedAt,
	}
	return s.db.WithContext(ctx).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "request_id"}, {Name: "attempt_no"}},
			DoUpdates: clause.Assignments(map[string]any{
				"upstream_request_id": rec.UpstreamRequestID,
				"upstream_task_id":    rec.UpstreamTaskID,
				"state":               rec.State,
				"failure_code":        rec.FailureCode,
				"failure_message":     rec.FailureMessage,
				"latency_ms":          rec.LatencyMS,
				"ttft_ms":             rec.TTFTMS,
				"usage_json":          rec.UsageJSON,
				"purchase_micros":     rec.PurchaseMicros,
				"finished_at":         rec.FinishedAt,
			}),
		}).
		Create(&rec).Error
}

// FinalizeRequest updates the terminal state and latency of ai.gateway_request.
func (s *Store) FinalizeRequest(ctx context.Context, reqID uuid.UUID, state, errCode, errMsg string, latencyMS int, charged int64) error {
	return s.db.WithContext(ctx).
		Model(&gatewayRequestRecord{}).
		Where("id = ?", reqID).
		Updates(map[string]any{
			"state":            state,
			"error_code":       errCode,
			"error_message":    errMsg,
			"total_latency_ms": latencyMS,
			"charged_credits":  charged,
			"updated_at":       time.Now().UTC(),
		}).Error
}

// ListRequests queries the indexed ai.gateway_request_history log (most recent 100, or filtered by id/model/state).
func (s *Store) ListRequests(ctx context.Context, filterID *uuid.UUID, modelFilter, stateFilter string) ([]model.RequestLogRecord, error) {
	var rows []struct {
		ID             uuid.UUID
		CreatedAt      time.Time
		ModelCode      string
		Capability     string
		Origin         string
		Stream         bool
		State          string
		ChargedCredits int64
		ErrorCode      string
		ErrorMessage   string
		TotalLatencyMS int
		AttemptCount   int
		Channels       string
		Credits        *model.RequestCredits `gorm:"embedded"`
	}
	q := s.db.WithContext(ctx).
		Table("ai.gateway_request_history AS r").
		Select(
			"r.id", "r.created_at", "r.model_code", "r.capability", "r.origin", "r.stream", "r.state",
			"r.charged_credits", "r.error_code", "r.error_message", "r.total_latency_ms",
			"c.reserved_micros/100000 AS reserved", "c.authorized_credits AS authorized",
			"c.held_micros/100000 AS held", "c.released_micros/100000 AS released",
			"c.extra_charged", "c.overage_credits AS overage",
			"COALESCE((SELECT count(*) FROM ai.gateway_attempt_history a WHERE a.request_id = r.id), 0) AS attempt_count",
			"COALESCE((SELECT string_agg(DISTINCT a.channel_name, ', ') FROM ai.gateway_attempt_history a WHERE a.request_id = r.id AND a.channel_name <> ''), '') AS channels",
		).
		Joins("LEFT JOIN ai.call_cost c ON c.request_id = r.id")
	if filterID != nil {
		q = q.Where("r.id = ?", *filterID)
	}
	if mf := strings.TrimSpace(modelFilter); mf != "" {
		q = q.Where("r.model_code ILIKE ?", "%"+mf+"%")
	}
	if sf := strings.TrimSpace(stateFilter); sf != "" {
		q = q.Where("r.state = ?", sf)
	}
	if err := q.Order("r.created_at DESC, r.id DESC").Limit(100).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.RequestLogRecord, 0, len(rows))
	for _, r := range rows {
		out = append(out, model.RequestLogRecord{
			ID:             r.ID,
			CreatedAt:      r.CreatedAt,
			ModelCode:      r.ModelCode,
			Capability:     model.Capability(r.Capability),
			Origin:         r.Origin,
			Stream:         r.Stream,
			State:          r.State,
			ChargedCredits: r.ChargedCredits,
			ErrorCode:      r.ErrorCode,
			ErrorMessage:   r.ErrorMessage,
			TotalLatencyMS: r.TotalLatencyMS,
			AttemptCount:   r.AttemptCount,
			Channels:       r.Channels,
			Credits:        r.Credits,
		})
	}
	return out, nil
}

// GetRequestDetail fetches a single request with all of its upstream attempt traces.
func (s *Store) GetRequestDetail(ctx context.Context, id uuid.UUID) (model.RequestLogRecord, error) {
	items, err := s.ListRequests(ctx, &id, "", "")
	if err != nil {
		return model.RequestLogRecord{}, err
	}
	if len(items) == 0 {
		return model.RequestLogRecord{}, model.ErrNotFound
	}
	rec := items[0]
	var aRows []gatewayAttemptRecord
	if err := s.db.WithContext(ctx).
		Table("ai.gateway_attempt_history").
		Where("request_id = ?", id).
		Order("attempt_no ASC").
		Find(&aRows).Error; err != nil {
		return model.RequestLogRecord{}, err
	}
	for _, a := range aRows {
		item := model.AttemptRecord{
			ID:                    a.ID,
			RequestID:             a.RequestID,
			AttemptNo:             a.AttemptNo,
			ChannelID:             a.ChannelID,
			ChannelName:           a.ChannelName,
			RouteID:               a.RouteID,
			CredentialID:          a.CredentialID,
			ResolvedUpstreamModel: a.ResolvedUpstreamModel,
			Protocol:              a.Protocol,
			UpstreamRequestID:     a.UpstreamRequestID,
			UpstreamTaskID:        a.UpstreamTaskID,
			State:                 a.State,
			FailureCode:           a.FailureCode,
			FailureMessage:        a.FailureMessage,
			LatencyMS:             a.LatencyMS,
			TTFTMS:                a.TTFTMS,
			PurchaseMicros:        a.PurchaseMicros,
			StartedAt:             a.StartedAt,
			FinishedAt:            a.FinishedAt,
		}
		var u model.Usage
		if json.Unmarshal(a.UsageJSON, &u) == nil && (u.InputTokens > 0 || u.OutputTokens > 0 || u.TotalTokens > 0 || u.Source != "") {
			item.Usage = &u
		}
		rec.Attempts = append(rec.Attempts, item)
	}
	return rec, nil
}

func (s *Store) insertCredentialTx(tx *gorm.DB, channelID uuid.UUID, in CredentialInput, _ bool) error {
	return s.insertCredentialWithIDTx(tx, channelID, uuid.New(), in)
}

func (s *Store) insertCredentialWithIDTx(tx *gorm.DB, channelID, credID uuid.UUID, in CredentialInput) error {
	if s.keyring == nil {
		return errors.New("gateway encryption keyring not configured")
	}
	ciphertext, keyID, err := s.keyring.Seal(channelID, credID, in.Secret)
	if err != nil {
		return err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = "默认密钥"
	}
	maxConc := in.MaxConcurrency
	if maxConc <= 0 {
		maxConc = 16
	}
	rpm := in.RPMLimit
	if rpm <= 0 {
		rpm = 600
	}
	weight := in.Weight
	if weight <= 0 {
		weight = 100
	}
	now := time.Now().UTC()
	rec := channelCredentialRecord{
		ID:             credID,
		ChannelID:      channelID,
		Name:           name,
		KeyLast4:       gwcrypto.MaskLast4(in.Secret),
		KeyFingerprint: s.keyring.Fingerprint(channelID.String(), in.Secret),
		KeyID:          keyID,
		Ciphertext:     ciphertext,
		QuotaGroup:     strings.TrimSpace(in.QuotaGroup),
		MaxConcurrency: maxConc,
		RPMLimit:       rpm,
		Weight:         weight,
		State:          string(model.CredentialActive),
		LastVerifiedAt: &now,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	return tx.Create(&rec).Error
}

func (s *Store) upsertChannelModelRouteTx(tx *gorm.DB, channelID uuid.UUID, presetID string, format model.APIFormat, sel model.ChannelModelSelection) error {
	upID := strings.TrimSpace(sel.UpstreamModelID)
	capType := sel.Capability
	if capType == "" {
		capType = InferCapability(upID, "")
	}
	proto := sel.Protocol
	if proto == "" {
		proto = DefaultProtocolFor(presetID, format, capType)
	}
	code := strings.TrimSpace(sel.LogicalCode)
	if code == "" {
		code = CanonicalLogicalCode(presetID, upID)
	}
	displayName := strings.TrimSpace(sel.DisplayName)
	if displayName == "" {
		enriched := EnrichCatalogModel(presetID, format, model.CatalogModel{ID: upID, LogicalCode: code, Capability: capType, Protocol: proto})
		displayName = enriched.DisplayName
	}

	var existing logicalModelRecord
	err := tx.Where("code = ?", code).Take(&existing).Error
	notFound := errors.Is(err, gorm.ErrRecordNotFound)
	if err != nil && !notFound {
		return err
	}

	// Media pricing depends on the reviewed mode and cannot be set by a channel selection.
	if capType == model.CapabilityImage || capType == model.CapabilityVideo {
		sel.PurchasePrice = nil
	}
	autoTariff := TariffFromPriceSpec(capType, sel.PurchasePrice)
	autoTariffJSON := marshalJSONB(autoTariff, "{}")
	autoReady := autoTariff != nil && pricing.IsPricingReady(model.PricingCatalogDefault, autoTariff)
	now := time.Now().UTC()

	var revID uuid.UUID
	switch {
	case notFound:
		lmID := uuid.New()
		revID = uuid.New()
		icon := presetID
		if p, ok := FindPreset(presetID); ok {
			icon = p.Icon
		}
		lmRec := logicalModelRecord{
			ID:                 lmID,
			Code:               code,
			Name:               displayName,
			Icon:               icon,
			Capability:         string(capType),
			Enabled:            true,
			ActiveRevisionID:   &revID,
			LegacyModelIDsJSON: []byte("[]"),
			PricingMode:        string(model.PricingCatalogDefault),
			SalePriceJSON:      []byte("{}"),
			SaleTariffJSON:     autoTariffJSON,
			PricingReady:       autoReady,
			CreatedAt:          now,
			UpdatedAt:          now,
		}
		if err := tx.Create(&lmRec).Error; err != nil {
			return err
		}
		revRec := logicalModelRevisionRecord{
			ID:                 revID,
			LogicalModelID:     lmID,
			Version:            1,
			CapabilitySpecJSON: marshalJSONB(nonNilAnyMap(sel.CapabilitySpec), "{}"),
			DefaultOptionsJSON: marshalJSONB(nonNilAnyMap(sel.DefaultOptions), "{}"),
			CreatedAt:          now,
		}
		if err := tx.Create(&revRec).Error; err != nil {
			return err
		}
	case existing.ArchivedAt != nil:
		// Restore a previously deleted logical model when re-onboarding the same provider/model.
		if existing.ActiveRevisionID != nil {
			revID = *existing.ActiveRevisionID
		} else {
			revID = uuid.New()
			revRec := logicalModelRevisionRecord{
				ID:                 revID,
				LogicalModelID:     existing.ID,
				Version:            1,
				CapabilitySpecJSON: []byte("{}"),
				DefaultOptionsJSON: []byte("{}"),
				CreatedAt:          now,
			}
			if err := tx.Create(&revRec).Error; err != nil {
				return err
			}
		}
		restoreUpdates := map[string]any{
			"archived_at":        nil,
			"enabled":            true,
			"name":               displayName,
			"capability":         string(capType),
			"active_revision_id": revID,
			"updated_at":         now,
		}
		if !existing.PricingReady && autoReady {
			restoreUpdates["sale_tariff_json"] = autoTariffJSON
			restoreUpdates["pricing_ready"] = true
		}
		if err := tx.Model(&logicalModelRecord{}).Where("id = ?", existing.ID).Updates(restoreUpdates).Error; err != nil {
			return err
		}
	case model.Capability(existing.Capability) != capType:
		return model.ErrInvalid
	case existing.ActiveRevisionID != nil:
		revID = *existing.ActiveRevisionID
		if !existing.PricingReady && autoReady {
			if err := tx.Model(&logicalModelRecord{}).
				Where("id = ? AND pricing_ready = ?", existing.ID, false).
				Updates(map[string]any{
					"sale_tariff_json": autoTariffJSON,
					"pricing_ready":    true,
					"updated_at":       now,
				}).Error; err != nil {
				return err
			}
		}
	default:
		revID = uuid.New()
		revRec := logicalModelRevisionRecord{
			ID:                 revID,
			LogicalModelID:     existing.ID,
			Version:            1,
			CapabilitySpecJSON: []byte("{}"),
			DefaultOptionsJSON: []byte("{}"),
			CreatedAt:          now,
		}
		if err := tx.Create(&revRec).Error; err != nil {
			return err
		}
		if err := tx.Model(&logicalModelRecord{}).
			Where("id = ?", existing.ID).
			Update("active_revision_id", revID).Error; err != nil {
			return err
		}
	}

	weight := sel.Weight
	if weight <= 0 {
		weight = 100
	}
	variantsJSON := marshalJSONB(nonNilVariants(sel.Variants), "[]")
	purchaseJSON := platformdb.JSONB("{}")
	if sel.PurchasePrice != nil {
		purchaseJSON = marshalJSONB(sel.PurchasePrice, "{}")
	}

	rtRec := logicalModelRouteRecord{
		ID:                uuid.New(),
		RevisionID:        revID,
		ChannelID:         channelID,
		UpstreamModelID:   upID,
		Protocol:          string(proto),
		VariantsJSON:      variantsJSON,
		Priority:          sel.Priority,
		Weight:            weight,
		Enabled:           sel.Enabled,
		UpstreamDelisted:  false,
		PurchasePriceJSON: purchaseJSON,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	// Reuse the typed INSERT values. A second binding through a map can
	// lose the JSONB valuer and encode bytes as bytea in simple protocol.
	columns := []string{"protocol", "variants_json", "priority", "weight", "enabled", "upstream_delisted", "updated_at"}
	if sel.PurchasePrice != nil {
		columns = append(columns, "purchase_price_json")
	}
	return tx.Clauses(clause.OnConflict{
		Columns: []clause.Column{
			{Name: "revision_id"},
			{Name: "channel_id"},
			{Name: "upstream_model_id"},
		},
		DoUpdates: clause.AssignmentColumns(columns),
	}).Create(&rtRec).Error
}

func buildSecret(apiKey, ak, sk string, format model.APIFormat) model.CredentialSecret {
	if format == model.APIFormatVolcengineMusic {
		return model.CredentialSecret{
			AccessKeyID:     strings.TrimSpace(ak),
			SecretAccessKey: strings.TrimSpace(sk),
			APIKey:          strings.TrimSpace(apiKey),
		}
	}
	return model.CredentialSecret{
		APIKey:          strings.TrimSpace(apiKey),
		AccessKeyID:     strings.TrimSpace(ak),
		SecretAccessKey: strings.TrimSpace(sk),
	}
}

func sanitizeSlug(raw string) string {
	var b strings.Builder
	for _, ch := range strings.ToLower(strings.TrimSpace(raw)) {
		if (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-' {
			b.WriteRune(ch)
		} else if ch == '_' {
			b.WriteByte('-')
		}
	}
	if b.Len() == 0 {
		return "provider"
	}
	return b.String()
}

func nonNilStringMap(m map[string]string) map[string]string {
	if m == nil {
		return map[string]string{}
	}
	return m
}

func nonNilAnyMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

func nonNilStringSlice(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func nonNilVariants(v []model.ChannelModelVariant) []model.ChannelModelVariant {
	if v == nil {
		return []model.ChannelModelVariant{}
	}
	return v
}

func (s *Store) validateEnabledModels(ctx context.Context, tx *gorm.DB, ids []uuid.UUID) error {
	store := *s
	store.db = tx
	rows, err := store.loadLogicalModels(ctx, store.logicalModels(ctx).Where("m.id IN ?", ids), false)
	if err != nil {
		return err
	}
	if len(rows) != len(ids) {
		return model.ErrNotFound
	}
	for _, row := range rows {
		if !row.Available {
			return fmt.Errorf("%w: %s", model.ErrInvalid, row.ToggleBlockedReason)
		}
	}
	return nil
}

// SetLogicalModelsEnabled updates the enabled state of the selected models.
func (s *Store) SetLogicalModelsEnabled(ctx context.Context, ids []uuid.UUID, enabled bool) error {
	return s.withLockedModels(ctx, ids, func(tx *gorm.DB, rows []logicalModelRecord) error {
		for _, row := range rows {
			if row.ActiveRevisionID == nil {
				return model.ErrNotFound
			}
		}
		if err := tx.Model(&logicalModelRecord{}).Where("id IN ? AND enabled <> ?", ids, enabled).Updates(map[string]any{"enabled": enabled, "updated_at": time.Now().UTC()}).Error; err != nil {
			return err
		}
		if enabled {
			return s.validateEnabledModels(ctx, tx, ids)
		}
		return nil
	})
}

func (s *Store) withLockedModels(ctx context.Context, ids []uuid.UUID, apply func(*gorm.DB, []logicalModelRecord) error) error {
	if len(ids) == 0 || len(ids) > 50 {
		return model.ErrInvalid
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if id == uuid.Nil || seen[id] {
			return model.ErrInvalid
		}
		seen[id] = true
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []logicalModelRecord
		if err := tx.Select("id", "active_revision_id").Clauses(clause.Locking{Strength: "UPDATE"}).Where("id IN ? AND archived_at IS NULL", ids).Order("id").Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) != len(ids) {
			return model.ErrNotFound
		}
		return apply(tx, rows)
	})
}
