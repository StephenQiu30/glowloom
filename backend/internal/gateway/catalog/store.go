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

	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/pricing"
)

// Store manages PostgreSQL persistence for the unified AI Gateway tables.
type Store struct {
	db          *gorm.DB
	keyring     *gwcrypto.Keyring
	publication func(context.Context, uuid.UUID) (model.PublishedTerms, error)
}

// WithPublication connects admin reads to the execution admission contract.
func (s *Store) WithPublication(lookup func(context.Context, uuid.UUID) (model.PublishedTerms, error)) *Store {
	s.publication = lookup
	return s
}

// NewStore creates a unified gateway PostgreSQL store.
func NewStore(db *gorm.DB, keyring *gwcrypto.Keyring) *Store {
	return &Store{db: db, keyring: keyring}
}

// SaveChannelInput carries the BeefTV-aligned one-shot channel + credentials + selected models payload.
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
	var rows []struct {
		ID          uuid.UUID
		Slug        string
		Name        string
		PresetID    string
		APIFormat   string
		BaseURL     string
		LogoAssetID *uuid.UUID
		Enabled     bool
		SortOrder   int
		HeadersJSON []byte
		RetiredJSON []byte
		ExtraConfig []byte
		CreatedAt   time.Time
		UpdatedAt   time.Time
	}
	err := s.db.WithContext(ctx).Raw(`
		SELECT id, slug, name, preset_id, api_format, base_url, logo_asset_id, enabled,
		       sort_order, headers_json, retired_models_json, extra_config, created_at, updated_at
		FROM ai.channel
		WHERE deleted_at IS NULL
		ORDER BY sort_order ASC, created_at ASC
	`).Scan(&rows).Error
	if err != nil {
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
		_ = json.Unmarshal(r.RetiredJSON, &ch.RetiredModels)
		_ = json.Unmarshal(r.ExtraConfig, &ch.ExtraConfig)
		idxByID[ch.ID] = len(channels)
		channels = append(channels, ch)
	}
	if len(channels) == 0 {
		return channels, nil
	}

	// Load credentials (masked only; ciphertext never serialized to JSON).
	var creds []struct {
		ID             uuid.UUID
		ChannelID      uuid.UUID
		Name           string
		KeyLast4       string
		KeyFingerprint string
		KeyID          string
		QuotaGroup     string
		MaxConcurrency int
		RPMLimit       int
		Weight         int
		State          string
		LastVerifiedAt *time.Time
		CreatedAt      time.Time
		UpdatedAt      time.Time
	}
	if err := s.db.WithContext(ctx).Raw(`
		SELECT id, channel_id, name, key_last4, key_fingerprint, key_id, quota_group,
		       max_concurrency, rpm_limit, weight, state, last_verified_at, created_at, updated_at
		FROM ai.channel_credential
		ORDER BY created_at ASC
	`).Scan(&creds).Error; err != nil {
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
	if err := s.db.WithContext(ctx).Raw(`
		SELECT r.channel_id, r.upstream_model_id, m.code AS logical_code, m.name AS display_name,
		       m.capability, r.protocol, r.enabled, r.priority, r.weight, r.variants_json, r.purchase_price_json AS purchase_json
		FROM ai.logical_model_route r
		JOIN ai.logical_model_revision rev ON rev.id = r.revision_id
		JOIN ai.logical_model m ON m.active_revision_id = rev.id AND m.archived_at IS NULL
		ORDER BY r.priority ASC, r.upstream_model_id ASC
	`).Scan(&routes).Error; err != nil {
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
	q := s.db.WithContext(ctx).Raw(`
		SELECT ch.id, ch.name, ch.preset_id, ch.api_format, ch.base_url, ch.headers_json, ch.extra_config,
		       cr.id AS cred_id, cr.key_id, cr.ciphertext
		FROM ai.channel ch
		JOIN ai.channel_credential cr ON cr.channel_id = ch.id AND cr.state = 'active'
		WHERE ch.id = ? AND ch.deleted_at IS NULL
		ORDER BY cr.weight DESC, cr.created_at ASC
		LIMIT 1
	`, channelID).Scan(&row)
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
// and syncs all selected models into logical_model + revision + route (BeefTV one-shot save).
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

	headersJSON, _ := json.Marshal(nonNilStringMap(in.Headers))
	retiredJSON, _ := json.Marshal(nonNilStringSlice(in.RetiredModels))
	extraJSON, _ := json.Marshal(nonNilAnyMap(in.ExtraConfig))

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if isCreate {
			slug := fmt.Sprintf("%s-%s", sanitizeSlug(presetID), channelID.String()[:8])
			if err := tx.Exec(`
				INSERT INTO ai.channel(id, slug, name, preset_id, api_format, base_url, logo_asset_id, enabled, sort_order, headers_json, retired_models_json, extra_config)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb)
			`, channelID, slug, name, presetID, string(apiFormat), baseURL, in.LogoAssetID, enabled, in.SortOrder, string(headersJSON), string(retiredJSON), string(extraJSON)).Error; err != nil {
				return err
			}
		} else {
			q := tx.Exec(`
				UPDATE ai.channel
				SET name = ?, preset_id = ?, api_format = ?, base_url = ?, logo_asset_id = COALESCE(?, logo_asset_id),
				    enabled = ?, sort_order = ?, headers_json = ?::jsonb, retired_models_json = ?::jsonb,
				    extra_config = ?::jsonb, updated_at = clock_timestamp()
				WHERE id = ? AND deleted_at IS NULL
			`, name, presetID, string(apiFormat), baseURL, in.LogoAssetID, enabled, in.SortOrder, string(headersJSON), string(retiredJSON), string(extraJSON), channelID)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected == 0 {
				return model.ErrNotFound
			}
		}

		// Seal and insert new credential if secret material was provided.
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

		// Disable routes on this channel not present in SelectedModels (when SelectedModels is provided).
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
			// Disable any previously enabled routes on this channel that were unchecked.
			var existing []struct {
				ID              uuid.UUID
				UpstreamModelID string
			}
			if err := tx.Raw(`SELECT id, upstream_model_id FROM ai.logical_model_route WHERE channel_id = ? AND enabled = true`, channelID).Scan(&existing).Error; err != nil {
				return err
			}
			for _, ex := range existing {
				if !keepUpstream[ex.UpstreamModelID] {
					if err := tx.Exec(`UPDATE ai.logical_model_route SET enabled = false, updated_at = clock_timestamp() WHERE id = ?`, ex.ID).Error; err != nil {
						return err
					}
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
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := tx.Exec(`UPDATE ai.channel SET enabled = false, deleted_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = ? AND deleted_at IS NULL`, channelID)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return model.ErrNotFound
		}
		if err := tx.Exec(`UPDATE ai.channel_credential SET state = 'disabled', updated_at = clock_timestamp() WHERE channel_id = ?`, channelID).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE ai.logical_model_route SET enabled = false, updated_at = clock_timestamp() WHERE channel_id = ?`, channelID).Error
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

// AddCredential appends a new active key to an existing channel (Magpie multi-key pool).
// If rotateFrom is non-nil, the previous key is transitioned to 'draining' in the same transaction.
func (s *Store) AddCredential(ctx context.Context, channelID uuid.UUID, in CredentialInput, rotateFrom *uuid.UUID) (model.Credential, error) {
	if in.Secret.IsEmpty() {
		return model.Credential{}, fmt.Errorf("%w: credential secret is required", model.ErrInvalid)
	}
	var createdID uuid.UUID
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var exists int
		if err := tx.Raw(`SELECT count(*) FROM ai.channel WHERE id = ? AND deleted_at IS NULL`, channelID).Scan(&exists).Error; err != nil {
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
			if err := tx.Exec(`UPDATE ai.channel_credential SET state = 'draining', updated_at = clock_timestamp() WHERE id = ? AND channel_id = ?`, *rotateFrom, channelID).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return model.Credential{}, err
	}
	var out model.Credential
	var stateStr string
	err = s.db.WithContext(ctx).Raw(`
		SELECT id, channel_id, name, key_last4, key_fingerprint, key_id, quota_group,
		       max_concurrency, rpm_limit, weight, state, last_verified_at, created_at, updated_at
		FROM ai.channel_credential WHERE id = ?
	`, createdID).Row().Scan(&out.ID, &out.ChannelID, &out.Name, &out.KeyLast4, &out.KeyFingerprint, &out.KeyID, &out.QuotaGroup, &out.MaxConcurrency, &out.RPMLimit, &out.Weight, &stateStr, &out.LastVerifiedAt, &out.CreatedAt, &out.UpdatedAt)
	out.State = model.CredentialState(stateStr)
	return out, err
}

// UpdateCredential updates mutable settings (name, state, weight, concurrency, rpm, quota_group) on a key.
func (s *Store) UpdateCredential(ctx context.Context, channelID, credID uuid.UUID, name string, state model.CredentialState, weight, maxConc, rpm int, quotaGroup string) error {
	if state != "" && state != model.CredentialActive && state != model.CredentialDraining && state != model.CredentialDisabled {
		return fmt.Errorf("%w: invalid credential state %q", model.ErrInvalid, state)
	}
	q := s.db.WithContext(ctx).Exec(`
		UPDATE ai.channel_credential
		SET name = CASE WHEN ? <> '' THEN ? ELSE name END,
		    state = CASE WHEN ? <> '' THEN ? ELSE state END,
		    weight = CASE WHEN ? > 0 THEN ? ELSE weight END,
		    max_concurrency = CASE WHEN ? > 0 THEN ? ELSE max_concurrency END,
		    rpm_limit = CASE WHEN ? > 0 THEN ? ELSE rpm_limit END,
		    quota_group = CASE WHEN ? <> '' THEN ? ELSE quota_group END,
		    updated_at = clock_timestamp()
		WHERE id = ? AND channel_id = ?
	`, name, name, string(state), string(state), weight, weight, maxConc, maxConc, rpm, rpm, quotaGroup, quotaGroup, credID, channelID)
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
	var rows []struct {
		ID                 uuid.UUID
		Code               string
		Name               string
		Icon               string
		Description        string
		Capability         string
		Enabled            bool
		SortOrder          int
		ActiveRevisionID   *uuid.UUID
		LegacyJSON         []byte
		PricingMode        string
		SaleMultiplier     *string
		SalePriceJSON    []byte
		SaleTariffJSON   []byte
		PricingReady     bool
		CapSpecJSON        []byte
		DefaultOptsJSON    []byte
		CreatedAt          time.Time
		UpdatedAt          time.Time
	}
	err := s.db.WithContext(ctx).Raw(`
		SELECT m.id, m.code, m.name, m.icon, m.description, m.capability, m.enabled, m.sort_order,
		       m.active_revision_id, m.legacy_model_ids_json AS legacy_json, m.pricing_mode,
		       trim_scale(m.sale_multiplier)::text AS sale_multiplier,
		       m.sale_price_json, m.sale_tariff_json, m.pricing_ready,
		       COALESCE(rev.capability_spec_json, '{}'::jsonb) AS cap_spec_json,
		       COALESCE(rev.default_options_json, '{}'::jsonb) AS default_opts_json,
		       m.created_at, m.updated_at
		FROM ai.logical_model m
		LEFT JOIN ai.logical_model_revision rev ON rev.id = m.active_revision_id
		WHERE m.archived_at IS NULL
		ORDER BY m.sort_order ASC, m.code ASC
	`).Scan(&rows).Error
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
			ID:                 r.ID,
			Code:               r.Code,
			Name:               r.Name,
			Icon:               r.Icon,
			Description:        r.Description,
			Capability:         model.Capability(r.Capability),
			Enabled:            r.Enabled,
			SortOrder:          r.SortOrder,
			ActiveRevisionID:   r.ActiveRevisionID,
			PricingMode:      mode,
			PricingReady:     r.PricingReady,
			CreatedAt:          r.CreatedAt,
			UpdatedAt:          r.UpdatedAt,
		}
		if r.SaleMultiplier != nil {
			lm.SaleMultiplier = *r.SaleMultiplier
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

	// Load all routes for active revisions along with channel active credential count.
	var rRows []struct {
		ID               uuid.UUID
		RevisionID       uuid.UUID
		ChannelID        uuid.UUID
		ChannelName      string
		ChannelPresetID  string
		ChannelAPIFormat string
		ChannelBaseURL   string
		ChannelEnabled   bool
		ActiveCreds      int
		UpstreamModelID  string
		Protocol         string
		VariantsJSON     []byte
		Priority         int
		Weight           int
		Enabled          bool
		UpstreamDelisted bool
		PurchaseJSON     []byte
		CreatedAt        time.Time
		UpdatedAt        time.Time
	}
	err = s.db.WithContext(ctx).Raw(`
		SELECT r.id, r.revision_id, r.channel_id, ch.name AS channel_name, ch.preset_id AS channel_preset_id,
		       ch.api_format AS channel_api_format, ch.base_url AS channel_base_url,
		       (ch.enabled AND ch.deleted_at IS NULL) AS channel_enabled,
		       (SELECT count(*) FROM ai.channel_credential cr WHERE cr.channel_id = ch.id AND cr.state = 'active') AS active_creds,
		       r.upstream_model_id, r.protocol, r.variants_json, r.priority, r.weight, r.enabled,
		       r.upstream_delisted, r.purchase_price_json AS purchase_json, r.created_at, r.updated_at
		FROM ai.logical_model_route r
		JOIN ai.channel ch ON ch.id = r.channel_id
		WHERE r.upstream_delisted = false
		ORDER BY r.priority ASC, r.weight DESC, r.created_at ASC
	`).Scan(&rRows).Error
	if err != nil {
		return nil, err
	}

	hasHealthyRoute := make([]bool, len(models))
	for _, rr := range rRows {
		idx, ok := idxByRev[rr.RevisionID]
		if !ok {
			continue
		}
		rt := model.LogicalModelRoute{
			ID:                  rr.ID,
			RevisionID:          rr.RevisionID,
			ChannelID:           rr.ChannelID,
			ChannelName:         rr.ChannelName,
			ChannelPresetID:     rr.ChannelPresetID,
			ChannelAPIFormat:    model.APIFormat(rr.ChannelAPIFormat),
			ChannelBaseURL:      rr.ChannelBaseURL,
			ChannelEnabled:      rr.ChannelEnabled,
			HasActiveCredential: rr.ActiveCreds > 0,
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
			if models[idx].SaleTariff == nil && models[idx].PricingMode == model.PricingCatalogDefault {
				derived := TariffFromPriceSpec(models[idx].Capability, &pp)
				if derived != nil && models[idx].SaleMultiplier != "" {
					derived.Multiplier = models[idx].SaleMultiplier
				}
				models[idx].SaleTariff = derived
			}
		}
		models[idx].Routes = append(models[idx].Routes, rt)
		models[idx].ConfiguredRoutes = append(models[idx].ConfiguredRoutes, rt)
		if rt.Enabled && rt.ChannelEnabled && rr.ActiveCreds > 0 && !rt.UpstreamDelisted {
			hasHealthyRoute[idx] = true
		}
	}

	for i := range models {
		m := &models[i]
		if m.SaleTariff == nil && m.PricingMode == model.PricingCatalogDefault {
			if ref := lookupBuiltinPriceSpec(m.Code, m.Routes); ref != nil {
				derived := TariffFromPriceSpec(m.Capability, ref)
				if derived != nil && m.SaleMultiplier != "" {
					derived.Multiplier = m.SaleMultiplier
				}
				m.SaleTariff = derived
			}
		}
		m.PricingReady = pricing.IsPricingReady(m.PricingMode, m.SaleTariff)
		m.CreditSummary = pricing.FormatPriceSummary(m.PricingMode, m.SaleTariff)
		switch {
		case !hasHealthyRoute[i]:
			m.Status = "no_route"
			m.Available = false
		case !m.PricingReady:
			m.Status = "pending_pricing"
			m.Available = false
		case !m.Enabled:
			m.Status = "disabled"
			m.Available = false
		default:
			m.Status = "active"
			m.Available = true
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

// UpdateLogicalModel updates logical model metadata, global Switch, unified pricing, and route ordering for all capabilities.
func (s *Store) UpdateLogicalModel(ctx context.Context, modelID uuid.UUID, in UpdateLogicalModelInput) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ActiveRevisionID *uuid.UUID
			Capability       model.Capability
			PricingMode      string
			SaleTariffJSON   []byte
		}
		if err := tx.Raw(`SELECT active_revision_id, capability, pricing_mode, sale_tariff_json FROM ai.logical_model WHERE id=? AND archived_at IS NULL FOR UPDATE`, modelID).Scan(&row).Error; err != nil {
			return err
		}
		activeRevID := row.ActiveRevisionID
		if activeRevID == nil {
			return model.ErrNotFound
		}
		if in.Name != nil {
			if err := tx.Exec(`UPDATE ai.logical_model SET name = ?, updated_at = clock_timestamp() WHERE id = ?`, strings.TrimSpace(*in.Name), modelID).Error; err != nil {
				return err
			}
		}
		if in.Description != nil {
			if err := tx.Exec(`UPDATE ai.logical_model SET description = ?, updated_at = clock_timestamp() WHERE id = ?`, strings.TrimSpace(*in.Description), modelID).Error; err != nil {
				return err
			}
		}
		if in.Enabled != nil {
			if err := tx.Exec(`UPDATE ai.logical_model SET enabled = ?, updated_at = clock_timestamp() WHERE id = ?`, *in.Enabled, modelID).Error; err != nil {
				return err
			}
		}
		if in.SortOrder != nil {
			if err := tx.Exec(`UPDATE ai.logical_model SET sort_order = ?, updated_at = clock_timestamp() WHERE id = ?`, *in.SortOrder, modelID).Error; err != nil {
				return err
			}
		}

		pricingChanged := in.PricingMode != nil || in.SaleMultiplier != nil || in.SaleTariff != nil || in.SalePrice != nil
		if pricingChanged {
			effMode := model.PricingMode(row.PricingMode)
			if in.PricingMode != nil {
				effMode = *in.PricingMode
			}
			var effTariff *model.TariffSpec
			if in.SaleTariff != nil {
				effTariff = in.SaleTariff
			} else if in.SalePrice != nil {
				effTariff = TariffFromPriceSpec(row.Capability, in.SalePrice)
			} else if len(row.SaleTariffJSON) > 2 {
				var existing model.TariffSpec
				if json.Unmarshal(row.SaleTariffJSON, &existing) == nil && existing.Kind != "" {
					effTariff = &existing
				}
			}
			if in.SaleMultiplier != nil {
				multStr := strings.TrimSpace(*in.SaleMultiplier)
				if effTariff != nil {
					effTariff.Multiplier = multStr
				}
				if multStr == "" {
					if err := tx.Exec(`UPDATE ai.logical_model SET sale_multiplier = NULL WHERE id = ?`, modelID).Error; err != nil {
						return err
					}
				} else {
					if err := tx.Exec(`UPDATE ai.logical_model SET sale_multiplier = ?::numeric WHERE id = ?`, multStr, modelID).Error; err != nil {
						return err
					}
				}
			}
			tariffJSON := "{}"
			if effTariff != nil {
				raw, _ := json.Marshal(effTariff)
				tariffJSON = string(raw)
			}
			ready := pricing.IsPricingReady(effMode, effTariff)
			if err := tx.Exec(`
				UPDATE ai.logical_model
				SET pricing_mode = ?,
				    sale_tariff_json = ?::jsonb,
				    pricing_ready = ?,
				    updated_at = clock_timestamp()
				WHERE id = ?
			`, string(effMode), tariffJSON, ready, modelID).Error; err != nil {
				return err
			}
		}
		if in.SalePrice != nil {
			raw, _ := json.Marshal(in.SalePrice)
			if err := tx.Exec(`UPDATE ai.logical_model SET sale_price_json = ?::jsonb, updated_at = clock_timestamp() WHERE id = ?`, string(raw), modelID).Error; err != nil {
				return err
			}
		}
		if in.DefaultOptions != nil {
			raw, _ := json.Marshal(in.DefaultOptions)
			if err := tx.Exec(`UPDATE ai.logical_model_revision SET default_options_json = ?::jsonb WHERE id = ?`, string(raw), *activeRevID).Error; err != nil {
				return err
			}
		}
		for _, rp := range in.Routes {
			w := rp.Weight
			if w <= 0 {
				w = 100
			}
			vJSON, _ := json.Marshal(nonNilVariants(rp.Variants))
			if rp.PurchasePrice != nil {
				pJSON, _ := json.Marshal(rp.PurchasePrice)
				if err := tx.Exec(`
					UPDATE ai.logical_model_route
					SET priority = ?, weight = ?, enabled = ?, variants_json = ?::jsonb, purchase_price_json = ?::jsonb, updated_at = clock_timestamp()
					WHERE id = ? AND revision_id = ?
				`, rp.Priority, w, rp.Enabled, string(vJSON), string(pJSON), rp.ID, *activeRevID).Error; err != nil {
					return err
				}
			} else {
				if err := tx.Exec(`
					UPDATE ai.logical_model_route
					SET priority = ?, weight = ?, enabled = ?, variants_json = ?::jsonb, updated_at = clock_timestamp()
					WHERE id = ? AND revision_id = ?
				`, rp.Priority, w, rp.Enabled, string(vJSON), rp.ID, *activeRevID).Error; err != nil {
					return err
				}
			}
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

	var createdRow struct {
		ID uuid.UUID
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var mRow struct {
			ActiveRevisionID *uuid.UUID
			Capability       model.Capability
		}
		res := tx.Raw(`SELECT active_revision_id, capability FROM ai.logical_model WHERE id = ? AND archived_at IS NULL FOR UPDATE`, modelID).Scan(&mRow)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 || mRow.ActiveRevisionID == nil {
			return model.ErrNotFound
		}

		var chRow struct {
			ID        uuid.UUID
			PresetID  string
			APIFormat model.APIFormat
		}
		chRes := tx.Raw(`SELECT id, preset_id, api_format FROM ai.channel WHERE id = ? AND deleted_at IS NULL`, in.ChannelID).Scan(&chRow)
		if chRes.Error != nil {
			return chRes.Error
		}
		if chRes.RowsAffected == 0 {
			return model.ErrNotFound
		}

		proto := in.Protocol
		if proto == "" {
			proto = DefaultProtocolFor(chRow.PresetID, chRow.APIFormat, mRow.Capability)
		}

		return tx.Raw(`
			INSERT INTO ai.logical_model_route(
				id, revision_id, channel_id, upstream_model_id, protocol,
				priority, weight, enabled, upstream_delisted
			)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, false)
			ON CONFLICT (revision_id, channel_id, upstream_model_id) DO UPDATE SET
				protocol = EXCLUDED.protocol,
				priority = EXCLUDED.priority,
				weight = EXCLUDED.weight,
				enabled = EXCLUDED.enabled,
				upstream_delisted = false,
				updated_at = clock_timestamp()
			RETURNING id
		`, uuid.New(), *mRow.ActiveRevisionID, in.ChannelID, upID, string(proto), in.Priority, weight, enabled).Scan(&createdRow).Error
	})
	if err != nil {
		return model.LogicalModelRoute{}, err
	}
	createdID := createdRow.ID

	var rr struct {
		ID               uuid.UUID
		RevisionID       uuid.UUID
		ChannelID        uuid.UUID
		ChannelName      string
		ChannelPresetID  string
		ChannelAPIFormat string
		ChannelBaseURL   string
		ChannelEnabled   bool
		ActiveCreds      int
		UpstreamModelID  string
		Protocol         string
		Priority         int
		Weight           int
		Enabled          bool
		UpstreamDelisted bool
		CreatedAt        time.Time
		UpdatedAt        time.Time
	}
	err = s.db.WithContext(ctx).Raw(`
		SELECT r.id, r.revision_id, r.channel_id, ch.name AS channel_name, ch.preset_id AS channel_preset_id,
		       ch.api_format AS channel_api_format, ch.base_url AS channel_base_url,
		       (ch.enabled AND ch.deleted_at IS NULL) AS channel_enabled,
		       (SELECT count(*) FROM ai.channel_credential cr WHERE cr.channel_id = ch.id AND cr.state = 'active') AS active_creds,
		       r.upstream_model_id, r.protocol, r.priority, r.weight, r.enabled,
		       r.upstream_delisted, r.created_at, r.updated_at
		FROM ai.logical_model_route r
		JOIN ai.channel ch ON ch.id = r.channel_id
		WHERE r.id = ?
	`, createdID).Scan(&rr).Error
	if err != nil {
		return model.LogicalModelRoute{}, err
	}
	return model.LogicalModelRoute{
		ID:                  rr.ID,
		RevisionID:          rr.RevisionID,
		ChannelID:           rr.ChannelID,
		ChannelName:         rr.ChannelName,
		ChannelPresetID:     rr.ChannelPresetID,
		ChannelAPIFormat:    model.APIFormat(rr.ChannelAPIFormat),
		ChannelBaseURL:      rr.ChannelBaseURL,
		ChannelEnabled:      rr.ChannelEnabled,
		HasActiveCredential: rr.ActiveCreds > 0,
		UpstreamModelID:     rr.UpstreamModelID,
		Protocol:            model.Protocol(rr.Protocol),
		Priority:            rr.Priority,
		Weight:              rr.Weight,
		Enabled:             rr.Enabled,
		UpstreamDelisted:    rr.UpstreamDelisted,
		CreatedAt:           rr.CreatedAt,
		UpdatedAt:           rr.UpdatedAt,
	}, nil
}

// DeleteModelRoute removes an unreferenced route from a logical model, or delists it if historical requests reference it.
func (s *Store) DeleteModelRoute(ctx context.Context, modelID, routeID uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var mRow struct {
			ActiveRevisionID *uuid.UUID
		}
		res := tx.Raw(`SELECT active_revision_id FROM ai.logical_model WHERE id = ? AND archived_at IS NULL FOR UPDATE`, modelID).Scan(&mRow)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 || mRow.ActiveRevisionID == nil {
			return model.ErrNotFound
		}
		revID := *mRow.ActiveRevisionID
		var refCount int64
		if err := tx.Raw(`
			SELECT (
				(SELECT count(*) FROM ai.gateway_request WHERE route_id = ?) +
				(SELECT count(*) FROM ai.gateway_attempt WHERE route_id = ?)
			)
		`, routeID, routeID).Scan(&refCount).Error; err != nil {
			return err
		}
		if refCount > 0 {
			q := tx.Exec(`
				UPDATE ai.logical_model_route
				SET enabled = false, upstream_delisted = true, updated_at = clock_timestamp()
				WHERE id = ? AND revision_id = ?
			`, routeID, revID)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected == 0 {
				return model.ErrNotFound
			}
			return nil
		}
		q := tx.Exec(`DELETE FROM ai.logical_model_route WHERE id = ? AND revision_id = ?`, routeID, revID)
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
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ActiveRevisionID *uuid.UUID
		}
		res := tx.Raw(`SELECT active_revision_id FROM ai.logical_model WHERE id = ? AND archived_at IS NULL FOR UPDATE`, modelID).Scan(&row)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return model.ErrNotFound
		}
		if err := tx.Exec(`
			UPDATE ai.logical_model
			SET enabled = false, archived_at = clock_timestamp(), updated_at = clock_timestamp()
			WHERE id = ?
		`, modelID).Error; err != nil {
			return err
		}
		if row.ActiveRevisionID != nil {
			if err := tx.Exec(`
				UPDATE ai.logical_model_route
				SET enabled = false, updated_at = clock_timestamp()
				WHERE revision_id = ?
			`, *row.ActiveRevisionID).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func lookupBuiltinPriceSpec(code string, routes []model.LogicalModelRoute) *model.PriceSpec {
	lc := strings.ToLower(strings.TrimSpace(code))
	upstreamIDs := make(map[string]struct{}, len(routes))
	for _, r := range routes {
		if id := strings.ToLower(strings.TrimSpace(r.UpstreamModelID)); id != "" {
			upstreamIDs[id] = struct{}{}
		}
	}
	for _, preset := range BuiltinPresets() {
		for _, cm := range preset.CuratedModels {
			if cm.PriceReference == nil {
				continue
			}
			if strings.ToLower(cm.LogicalCode) == lc || strings.ToLower(cm.ID) == lc {
				return cm.PriceReference
			}
			if _, ok := upstreamIDs[strings.ToLower(cm.ID)]; ok {
				return cm.PriceReference
			}
		}
	}
	return nil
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
	q := s.db.WithContext(ctx).Raw(`
		SELECT m.id, m.code, m.name, m.icon, m.capability, m.enabled, m.active_revision_id,
		       m.pricing_mode, m.sale_price_json,
		       COALESCE(rev.capability_spec_json, '{}'::jsonb) AS cap_spec_json,
		       COALESCE(rev.default_options_json, '{}'::jsonb) AS default_opts_json
		FROM ai.logical_model m
		LEFT JOIN ai.logical_model_revision rev ON rev.id = m.active_revision_id
		WHERE m.archived_at IS NULL AND m.enabled = true
		  AND (m.code = ? OR m.legacy_model_ids_json ? ?)
		LIMIT 1
	`, code, code).Scan(&mRow)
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
	err := s.db.WithContext(ctx).Raw(`
		SELECT r.id AS route_id, ch.id AS channel_id, ch.name AS channel_name, ch.preset_id AS channel_preset_id,
		       ch.api_format AS channel_api_format, ch.base_url AS channel_base_url,
		       ch.headers_json AS channel_headers, ch.extra_config AS channel_extra,
		       r.upstream_model_id, r.protocol, r.variants_json, r.priority, r.weight AS route_weight,
		       cr.id AS cred_id, cr.name AS cred_name, cr.key_last4, cr.key_id, cr.ciphertext,
		       cr.quota_group, cr.max_concurrency, cr.rpm_limit, cr.weight AS cred_weight
		FROM ai.logical_model_route r
		JOIN ai.channel ch ON ch.id = r.channel_id AND ch.enabled = true AND ch.deleted_at IS NULL
		JOIN ai.channel_credential cr ON cr.channel_id = ch.id AND cr.state = 'active'
		WHERE r.revision_id = ? AND r.enabled = true AND r.upstream_delisted = false
		ORDER BY r.priority ASC, r.weight DESC, cr.weight DESC
	`, *mRow.ActiveRevisionID).Scan(&cRows).Error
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
	return s.db.WithContext(ctx).Exec(`
		INSERT INTO ai.gateway_request(id, scope_id, actor_id, project_id, run_id, origin, idempotency_key, model_code, revision_id, capability, stream, state)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending')
	`, reqID, scopeID, actorID, projectID, runID, origin, idempKey, modelCode, revID, string(capability), stream).Error
}

// RecordAttempt inserts or updates an attempt audit record.
func (s *Store) RecordAttempt(ctx context.Context, a model.AttemptRecord) error {
	usageJSON, _ := json.Marshal(a.Usage)
	if len(usageJSON) == 0 || string(usageJSON) == "null" {
		usageJSON = []byte("{}")
	}
	return s.db.WithContext(ctx).Exec(`
		INSERT INTO ai.gateway_attempt(
			id, request_id, attempt_no, channel_id, channel_name, route_id, credential_id,
			resolved_upstream_model, protocol, upstream_request_id, upstream_task_id,
			state, failure_code, failure_message, latency_ms, ttft_ms, usage_json, purchase_micros,
			started_at, finished_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?)
		ON CONFLICT (request_id, attempt_no) DO UPDATE SET
			upstream_request_id = EXCLUDED.upstream_request_id,
			upstream_task_id = EXCLUDED.upstream_task_id,
			state = EXCLUDED.state,
			failure_code = EXCLUDED.failure_code,
			failure_message = EXCLUDED.failure_message,
			latency_ms = EXCLUDED.latency_ms,
			ttft_ms = EXCLUDED.ttft_ms,
			usage_json = EXCLUDED.usage_json,
			purchase_micros = EXCLUDED.purchase_micros,
			finished_at = EXCLUDED.finished_at
	`, a.ID, a.RequestID, a.AttemptNo, a.ChannelID, a.ChannelName, a.RouteID, a.CredentialID,
		a.ResolvedUpstreamModel, a.Protocol, a.UpstreamRequestID, a.UpstreamTaskID,
		a.State, a.FailureCode, a.FailureMessage, a.LatencyMS, a.TTFTMS, string(usageJSON), a.PurchaseMicros,
		a.StartedAt, a.FinishedAt).Error
}

// FinalizeRequest updates the terminal state and latency of ai.gateway_request.
func (s *Store) FinalizeRequest(ctx context.Context, reqID uuid.UUID, state, errCode, errMsg string, latencyMS int, charged int64) error {
	return s.db.WithContext(ctx).Exec(`
		UPDATE ai.gateway_request
		SET state = ?, error_code = ?, error_message = ?, total_latency_ms = ?, charged_credits = ?, updated_at = clock_timestamp()
		WHERE id = ?
	`, state, errCode, errMsg, latencyMS, charged, reqID).Error
}

// ListRequests queries the indexed ai.gateway_request log (most recent 100, or filtered by id/model/state).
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
	err := s.db.WithContext(ctx).Raw(`
		SELECT r.id, r.created_at, r.model_code, r.capability, r.origin, r.stream, r.state,
		       r.charged_credits, r.error_code, r.error_message, r.total_latency_ms,
         c.reserved_micros/100000 AS reserved, c.authorized_credits AS authorized,
         c.held_micros/100000 AS held, c.released_micros/100000 AS released,
         c.extra_charged, c.overage_credits AS overage,
		       COALESCE((SELECT count(*) FROM ai.gateway_attempt_history a WHERE a.request_id = r.id), 0) AS attempt_count,
		       COALESCE((SELECT string_agg(DISTINCT a.channel_name, ', ') FROM ai.gateway_attempt_history a WHERE a.request_id = r.id AND a.channel_name <> ''), '') AS channels
		FROM ai.gateway_request_history r
  LEFT JOIN ai.call_cost c ON c.request_id = r.id
		WHERE (?::uuid IS NULL OR r.id = ?)
		  AND (? = '' OR r.model_code ILIKE '%' || ? || '%')
		  AND (? = '' OR r.state = ?)
		ORDER BY r.created_at DESC, r.id DESC
		LIMIT 100
	`, filterID, filterID, strings.TrimSpace(modelFilter), strings.TrimSpace(modelFilter), strings.TrimSpace(stateFilter), strings.TrimSpace(stateFilter)).Scan(&rows).Error
	if err != nil {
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
	var aRows []struct {
		ID                    uuid.UUID
		RequestID             uuid.UUID
		AttemptNo             int
		ChannelID             *uuid.UUID
		ChannelName           string
		RouteID               *uuid.UUID
		CredentialID          *uuid.UUID
		ResolvedUpstreamModel string
		Protocol              string
		UpstreamRequestID     string
		UpstreamTaskID        string
		State                 string
		FailureCode           string
		FailureMessage        string
		LatencyMS             int
		TTFTMS                int
		UsageJSON             []byte
		PurchaseMicros        int64
		StartedAt             time.Time
		FinishedAt            *time.Time
	}
	if err := s.db.WithContext(ctx).Raw(`
		SELECT id, request_id, attempt_no, channel_id, channel_name, route_id, credential_id,
		       resolved_upstream_model, protocol, upstream_request_id, upstream_task_id,
		       state, failure_code, failure_message, latency_ms, ttft_ms, usage_json,
		       purchase_micros, started_at, finished_at
		FROM ai.gateway_attempt_history
		WHERE request_id = ?
		ORDER BY attempt_no ASC
	`, id).Scan(&aRows).Error; err != nil {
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
	fp := s.keyring.Fingerprint(channelID.String(), in.Secret)
	last4 := gwcrypto.MaskLast4(in.Secret)
	now := time.Now().UTC()
	return tx.Exec(`
		INSERT INTO ai.channel_credential(
			id, channel_id, name, key_last4, key_fingerprint, key_id, ciphertext,
			quota_group, max_concurrency, rpm_limit, weight, state, last_verified_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
	`, credID, channelID, name, last4, fp, keyID, ciphertext, strings.TrimSpace(in.QuotaGroup), maxConc, rpm, weight, now).Error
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

	var existing struct {
		Capability       model.Capability
		ID               uuid.UUID
		ActiveRevisionID *uuid.UUID
		PricingReady     bool
		ArchivedAt       *time.Time
	}
	q := tx.Raw(`SELECT id, capability, active_revision_id, pricing_ready, archived_at FROM ai.logical_model WHERE code = ? LIMIT 1`, code).Scan(&existing)
	if q.Error != nil {
		return q.Error
	}

	autoTariff := TariffFromPriceSpec(capType, sel.PurchasePrice)
	autoTariffJSON := "{}"
	autoReady := false
	if autoTariff != nil {
		if raw, err := json.Marshal(autoTariff); err == nil {
			autoTariffJSON = string(raw)
		}
		autoReady = pricing.IsPricingReady(model.PricingCatalogDefault, autoTariff)
	}

	var revID uuid.UUID
	switch {
	case q.RowsAffected == 0:
		lmID := uuid.New()
		revID = uuid.New()
		icon := presetID
		if p, ok := FindPreset(presetID); ok {
			icon = p.Icon
		}
		capSpecJSON, _ := json.Marshal(nonNilAnyMap(sel.CapabilitySpec))
		defOptsJSON, _ := json.Marshal(nonNilAnyMap(sel.DefaultOptions))
		if err := tx.Exec(`
			INSERT INTO ai.logical_model(id, code, name, icon, capability, enabled, active_revision_id, pricing_mode, sale_tariff_json, pricing_ready)
			VALUES (?, ?, ?, ?, ?, true, ?, 'catalog_default', ?::jsonb, ?)
		`, lmID, code, displayName, icon, string(capType), revID, autoTariffJSON, autoReady).Error; err != nil {
			return err
		}
		if err := tx.Exec(`
			INSERT INTO ai.logical_model_revision(id, logical_model_id, version, capability_spec_json, default_options_json)
			VALUES (?, ?, 1, ?::jsonb, ?::jsonb)
		`, revID, lmID, string(capSpecJSON), string(defOptsJSON)).Error; err != nil {
			return err
		}
	case existing.ArchivedAt != nil:
		// Restore a previously deleted logical model when re-onboarding the same provider/model.
		if existing.ActiveRevisionID != nil {
			revID = *existing.ActiveRevisionID
		} else {
			revID = uuid.New()
			if err := tx.Exec(`
				INSERT INTO ai.logical_model_revision(id, logical_model_id, version) VALUES (?, ?, 1)
			`, revID, existing.ID).Error; err != nil {
				return err
			}
		}
		if err := tx.Exec(`
			UPDATE ai.logical_model
			SET archived_at = NULL,
			    enabled = true,
			    name = ?,
			    capability = ?,
			    active_revision_id = ?,
			    sale_tariff_json = CASE WHEN NOT pricing_ready AND ? THEN ?::jsonb ELSE sale_tariff_json END,
			    pricing_ready = CASE WHEN NOT pricing_ready AND ? THEN true ELSE pricing_ready END,
			    updated_at = clock_timestamp()
			WHERE id = ?
		`, displayName, string(capType), revID, autoReady, autoTariffJSON, autoReady, existing.ID).Error; err != nil {
			return err
		}
	case existing.Capability != capType:
		return model.ErrInvalid
	case existing.ActiveRevisionID != nil:
		revID = *existing.ActiveRevisionID
		if !existing.PricingReady && autoReady {
			_ = tx.Exec(`
				UPDATE ai.logical_model
				SET sale_tariff_json = ?::jsonb, pricing_ready = true, updated_at = clock_timestamp()
				WHERE id = ? AND NOT pricing_ready
			`, autoTariffJSON, existing.ID).Error
		}
	default:
		revID = uuid.New()
		if err := tx.Exec(`
			INSERT INTO ai.logical_model_revision(id, logical_model_id, version) VALUES (?, ?, 1)
		`, revID, existing.ID).Error; err != nil {
			return err
		}
		if err := tx.Exec(`UPDATE ai.logical_model SET active_revision_id = ? WHERE id = ?`, revID, existing.ID).Error; err != nil {
			return err
		}
	}

	weight := sel.Weight
	if weight <= 0 {
		weight = 100
	}
	variantsJSON, _ := json.Marshal(nonNilVariants(sel.Variants))
	purchaseJSON := []byte("{}")
	if sel.PurchasePrice != nil {
		purchaseJSON, _ = json.Marshal(sel.PurchasePrice)
	}

	return tx.Exec(`
		INSERT INTO ai.logical_model_route(
			id, revision_id, channel_id, upstream_model_id, protocol, variants_json,
			priority, weight, enabled, upstream_delisted, purchase_price_json
		)
		VALUES (?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, false, ?::jsonb)
		ON CONFLICT (revision_id, channel_id, upstream_model_id) DO UPDATE SET
			protocol = EXCLUDED.protocol,
			variants_json = EXCLUDED.variants_json,
			priority = EXCLUDED.priority,
			weight = EXCLUDED.weight,
			enabled = EXCLUDED.enabled,
			upstream_delisted = false,
			purchase_price_json = CASE WHEN EXCLUDED.purchase_price_json <> '{}'::jsonb THEN EXCLUDED.purchase_price_json ELSE ai.logical_model_route.purchase_price_json END,
			updated_at = clock_timestamp()
	`, uuid.New(), revID, channelID, upID, string(proto), string(variantsJSON), sel.Priority, weight, sel.Enabled, string(purchaseJSON)).Error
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
