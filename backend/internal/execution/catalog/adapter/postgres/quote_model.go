package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// These expressions use the same aliases in listing, new quotes and freshness
// reads. A managed model's draft pointer never selects a sale version.
const (
	activeReleaseJoin = `LEFT JOIN catalog.model_release AS published
	  ON published.id=m.active_release_id AND published.model_id=m.id AND published.status='active'`
	publishedVersion = `CASE WHEN provider.adapter_key IN (%[1]s) THEN published.model_version_id ELSE m.current_version_id END`
	currentSaleJoin  = `LATERAL (
	  SELECT id, version_no, unit, rule, currency, fx_rate_to_cny, source_url, reviewed_at, effective_from
	  FROM catalog.price_rule_version
	  WHERE (provider.adapter_key NOT IN (%[1]s) OR id=published.price_version_id)
	    AND model_profile_id=m.id AND effective_from<=%[2]s AND NOT is_delete
	  ORDER BY effective_from DESC, version_no DESC LIMIT 1)`
	publishedPresetEnabled = `(provider.adapter_key NOT IN (%[1]s) OR EXISTS (
	  SELECT 1 FROM catalog.provider_config_version pc
	  JOIN catalog.provider_preset_version pv ON pv.id=pc.preset_version_id
	  JOIN catalog.provider_preset preset ON preset.id=pv.preset_id
	  WHERE pc.id=published.config_version_id AND NOT preset.emergency_disabled))`
)

type quoteModelRow struct {
	ReleaseID          uuid.UUID
	ModelID            uuid.UUID
	VersionID          uuid.UUID
	ProviderModelID    string
	Region             string
	Modes              string
	InputRoles         string
	Limits             string
	ParamSchema        string
	PriceID            uuid.UUID
	PriceVersionNo     int
	PriceUnit          string
	PriceRule          string
	PriceCurrency      string
	PriceFXRateToCNY   *string
	PriceSourceURL     *string
	PriceReviewedAt    *time.Time
	PriceEffectiveFrom time.Time
}

func (row quoteModelRow) snapshot() (application.QuoteModelSnapshot, error) {
	var modes, roles []string
	if err := json.Unmarshal([]byte(row.Modes), &modes); err != nil {
		return application.QuoteModelSnapshot{}, fmt.Errorf("decode free quote model modes: %w", err)
	}
	if err := json.Unmarshal([]byte(row.InputRoles), &roles); err != nil {
		return application.QuoteModelSnapshot{}, fmt.Errorf("decode free quote input roles: %w", err)
	}
	price := domain.PriceRuleVersion{
		ID: row.PriceID, ModelID: row.ModelID, VersionNo: row.PriceVersionNo,
		Unit: domain.PriceUnit(row.PriceUnit), Rule: json.RawMessage(row.PriceRule),
		Currency: row.PriceCurrency, ReviewedAt: row.PriceReviewedAt, EffectiveFrom: row.PriceEffectiveFrom,
	}
	if row.PriceFXRateToCNY != nil {
		price.FXRateToCNY = *row.PriceFXRateToCNY
	}
	if row.PriceSourceURL != nil {
		price.SourceURL = *row.PriceSourceURL
	}
	return application.QuoteModelSnapshot{
		ReleaseID: row.ReleaseID, ModelVersionID: row.VersionID, ProviderModelID: row.ProviderModelID,
		Region: row.Region, Modes: modes, InputRoles: roles, Limits: json.RawMessage(row.Limits),
		ParamSchema: json.RawMessage(row.ParamSchema), Price: price,
	}, nil
}

// LockCapabilityDefault returns the model designated by the active default release.
func (s *Store) LockCapabilityDefault(ctx context.Context, capability string) (string, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return "", err
	}
	var row struct{ Key string }
	result := tx.Table("catalog.capability_default AS d").
		Select("m.model_key AS key").
		Joins("JOIN catalog.model_release AS r ON r.id = d.release_id AND r.status = 'active'").
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id AND m.active_release_id = r.id").
		Where("d.capability = ? AND m.capability = d.capability AND m.status = ? AND NOT m.is_delete", capability, "active").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "d, m, r", Raw: true}}).
		Scan(&row)
	if result.Error != nil {
		return "", result.Error
	}
	if result.RowsAffected != 1 {
		return "", application.ErrModelSourceUnavailable
	}
	return row.Key, nil
}

// LockEditorQuoteModel resolves the published version in an already authorized draft.
func (s *Store) LockEditorQuoteModel(ctx context.Context, versionID uuid.UUID) (application.QuoteModelIdentity, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return application.QuoteModelIdentity{}, err
	}
	var model application.QuoteModelIdentity
	publishedVer := fmt.Sprintf(publishedVersion, domain.ManagedCloudSQLInList())
	result := tx.Table("catalog.model_profile AS m").
		Select("m.model_key AS key, m.capability").
		Joins("JOIN catalog.provider AS provider ON provider.id = m.provider_id").
		Joins(activeReleaseJoin).
		Where(publishedVer+" = ? AND m.status = ? AND NOT m.is_delete AND NOT provider.is_delete", versionID, "active").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, provider", Raw: true}}).
		Scan(&model)
	if result.Error != nil {
		return application.QuoteModelIdentity{}, result.Error
	}
	if result.RowsAffected != 1 {
		return application.QuoteModelIdentity{}, application.ErrModelSourceUnavailable
	}
	return model, nil
}

// LockQuoteModel reads the contractual model, roles and sale price for a new quote.
func (s *Store) LockQuoteModel(ctx context.Context, modelKey, capability, mode string, allowOverseas bool, at time.Time) (application.QuoteModelSnapshot, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return application.QuoteModelSnapshot{}, err
	}
	var row quoteModelRow
	managedCloud := domain.ManagedCloudSQLInList()
	publishedVer := fmt.Sprintf(publishedVersion, managedCloud)
	saleJoin := fmt.Sprintf(currentSaleJoin, managedCloud, "?")
	presetEnabled := fmt.Sprintf(publishedPresetEnabled, managedCloud)
	read := tx.Table("catalog.model_profile AS m").
		Select(`published.id AS release_id, m.id AS model_id, v.id AS version_id,
			v.provider_model_id, provider.region,
			to_jsonb(v.modes)::text AS modes,
			to_jsonb(capability.input_roles)::text AS input_roles,
			v.limits::text AS limits, v.param_schema::text AS param_schema,
			price.id AS price_id, price.version_no AS price_version_no,
			price.unit AS price_unit, price.rule::text AS price_rule,
			price.currency::text AS price_currency,
			price.fx_rate_to_cny::text AS price_fx_rate_to_cny,
			price.source_url AS price_source_url, price.reviewed_at AS price_reviewed_at, price.effective_from AS price_effective_from`).
		Joins("JOIN catalog.provider AS provider ON provider.id = m.provider_id AND NOT provider.is_delete").
		Joins(activeReleaseJoin).
		Joins("JOIN catalog.capability AS capability ON capability.key = m.capability AND NOT capability.is_delete").
		Joins("JOIN catalog.model_profile_version AS v ON v.id = "+publishedVer+" AND v.model_profile_id = m.id AND NOT v.is_delete").
		Joins("JOIN "+saleJoin+" AS price ON true", at).
		Where("m.model_key = ? AND (provider.adapter_key IN ("+managedCloud+") OR (provider.status = 'active' AND EXISTS(SELECT 1 FROM catalog.provider_credential k WHERE k.provider_id = provider.id AND k.status = 'active' AND NOT k.is_delete))) AND "+presetEnabled+" AND m.capability = ? AND m.status = 'active' AND NOT m.is_delete AND ? = ANY(v.modes) AND ? = ANY(capability.modes) AND 'prompt' = ANY(capability.input_roles) AND (? OR provider.region = 'domestic')",
			modelKey, capability, mode, mode, allowOverseas).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, provider", Raw: true}}).
		Scan(&row)
	if read.Error != nil {
		return application.QuoteModelSnapshot{}, fmt.Errorf("read current free quote model: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return application.QuoteModelSnapshot{}, application.ErrModelSourceUnavailable
	}
	return row.snapshot()
}

// LockQuoteVersions resolves the current sale from an earlier model version.
// Confirmation decides how the current facts affect the already frozen quote.
func (s *Store) LockQuoteVersions(ctx context.Context, quotedVersion uuid.UUID, capability, mode string, allowOverseas bool, at time.Time) (application.QuoteVersions, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return application.QuoteVersions{}, err
	}
	var current application.QuoteVersions
	managedCloud := domain.ManagedCloudSQLInList()
	publishedVer := fmt.Sprintf(publishedVersion, managedCloud)
	saleJoin := fmt.Sprintf(currentSaleJoin, managedCloud, "?")
	presetEnabled := fmt.Sprintf(publishedPresetEnabled, managedCloud)
	result := tx.Table("catalog.model_profile_version AS quoted_version").
		Select("published.id AS release_id, current_version.id AS model_version_id, price.id AS price_version_id").
		Joins("JOIN catalog.model_profile AS m ON m.id = quoted_version.model_profile_id AND NOT m.is_delete").
		Joins("JOIN catalog.provider AS provider ON provider.id = m.provider_id AND NOT provider.is_delete").
		Joins(`JOIN LATERAL (SELECT k.id FROM catalog.provider_credential k WHERE k.provider_id = provider.id
			AND (k.status = 'active' OR (provider.adapter_key IN (`+managedCloud+`) AND k.status = 'draining' AND k.pool_enabled)) AND NOT k.is_delete
			ORDER BY k.id LIMIT 1 FOR SHARE OF k) credential ON true`).
		Joins(activeReleaseJoin).
		Joins("JOIN catalog.capability AS capability ON capability.key = m.capability AND NOT capability.is_delete").
		Joins("JOIN catalog.model_profile_version AS current_version ON current_version.id = "+publishedVer+" AND current_version.model_profile_id = m.id AND NOT current_version.is_delete").
		Joins("LEFT JOIN "+saleJoin+" AS price ON true", at).
		Where("quoted_version.id = ? AND "+presetEnabled+" AND NOT quoted_version.is_delete AND m.capability = ? AND m.status = 'active' AND provider.status = 'active' AND (? OR provider.region = 'domestic') AND ? = ANY(current_version.modes)",
			quotedVersion, capability, allowOverseas, mode).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, provider", Raw: true}}).
		Scan(&current)
	if result.Error != nil {
		return application.QuoteVersions{}, fmt.Errorf("read current quote model and price: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.QuoteVersions{}, nil
	}
	return current, nil
}

// LockTrialQuoteModel reads an explicitly selected draft or active release.
// The caller verifies platform and project authority before requesting it.
func (s *Store) LockTrialQuoteModel(ctx context.Context, releaseID uuid.UUID, allowOverseas bool) (application.QuoteModelIdentity, application.QuoteModelSnapshot, error) {
	tx, err := s.requireModelReadTransaction(ctx)
	if err != nil {
		return application.QuoteModelIdentity{}, application.QuoteModelSnapshot{}, err
	}
	var row struct {
		Snapshot quoteModelRow `gorm:"embedded"`
		application.QuoteModelIdentity
	}
	result := tx.Table("catalog.model_release AS r").
		Select(`m.model_key AS key, m.capability, r.id AS release_id, m.id AS model_id, v.id AS version_id,
			v.provider_model_id, p.region, to_jsonb(v.modes)::text AS modes, to_jsonb(cap.input_roles)::text AS input_roles,
			v.limits::text AS limits, v.param_schema::text AS param_schema, price.id AS price_id, price.version_no AS price_version_no,
			price.unit AS price_unit, price.rule::text AS price_rule, price.currency::text AS price_currency, price.fx_rate_to_cny::text AS price_fx_rate_to_cny,
			price.source_url AS price_source_url, price.reviewed_at AS price_reviewed_at, price.effective_from AS price_effective_from`).
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
		Joins("JOIN catalog.model_profile_version AS v ON v.id = r.model_version_id").
		Joins("JOIN catalog.price_rule_version AS price ON price.id = r.price_version_id").
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("JOIN catalog.capability AS cap ON cap.key = m.capability").
		Where("r.id = ? AND "+trialReleaseState+" AND NOT m.is_delete AND NOT p.is_delete AND NOT v.is_delete AND NOT price.is_delete AND price.effective_from <= now() AND (? OR p.region = 'domestic')", releaseID, allowOverseas).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m, p, r", Raw: true}}).
		Scan(&row)
	if result.Error != nil {
		return application.QuoteModelIdentity{}, application.QuoteModelSnapshot{}, result.Error
	}
	if result.RowsAffected != 1 {
		return application.QuoteModelIdentity{}, application.QuoteModelSnapshot{}, application.ErrModelSourceUnavailable
	}
	snapshot, err := row.Snapshot.snapshot()
	return row.QuoteModelIdentity, snapshot, err
}
