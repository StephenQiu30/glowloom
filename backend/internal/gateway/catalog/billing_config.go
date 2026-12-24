package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/pricing"
)

// GetBillingConfig returns the platform-level billing benchmark.
// Falls back to defaults (1 credit = 0.1 CNY, 1 USD = 8 CNY, multiplier 1.1)
// if the table has not been seeded yet.
func (s *Store) GetBillingConfig(ctx context.Context) (model.BillingConfig, error) {
	var row struct {
		MicrosPerCredit       int64
		USDToCNYRate          string
		DefaultSaleMultiplier string
		UpdatedBy             *uuid.UUID
		UpdatedAt             *time.Time
	}
	res := s.db.WithContext(ctx).Raw(`
		SELECT micros_per_credit,
		       trim_scale(usd_to_cny_rate)::text AS usd_to_cny_rate,
		       trim_scale(default_sale_multiplier)::text AS default_sale_multiplier,
		       updated_by, updated_at
		FROM ai.gateway_billing_config
		WHERE id = 1
	`).Scan(&row)
	if res.Error != nil {
		// Graceful fallback if migration hasn't been applied in isolated legacy test DBs.
		if strings.Contains(res.Error.Error(), "gateway_billing_config") {
			return pricing.DefaultBillingConfig(), nil
		}
		return model.BillingConfig{}, res.Error
	}
	if res.RowsAffected == 0 {
		return pricing.DefaultBillingConfig(), nil
	}
	return model.BillingConfig{
		MicrosPerCredit:       row.MicrosPerCredit,
		USDToCNYRate:          row.USDToCNYRate,
		DefaultSaleMultiplier: row.DefaultSaleMultiplier,
		UpdatedBy:             row.UpdatedBy,
		UpdatedAt:             row.UpdatedAt,
	}, nil
}

// UpdateBillingConfig validates and persists the platform USD->CNY rate and default sale multiplier.
func (s *Store) UpdateBillingConfig(ctx context.Context, usdToCNYRate, defaultMultiplier string, actorID *uuid.UUID) (model.BillingConfig, error) {
	fxStr := strings.TrimSpace(usdToCNYRate)
	multStr := strings.TrimSpace(defaultMultiplier)
	if fx, ok := new(big.Rat).SetString(fxStr); !ok || fx.Sign() <= 0 {
		return model.BillingConfig{}, fmt.Errorf("%w: usd_to_cny_rate must be positive", model.ErrInvalid)
	}
	if m, ok := new(big.Rat).SetString(multStr); !ok || m.Sign() <= 0 {
		return model.BillingConfig{}, fmt.Errorf("%w: default_sale_multiplier must be positive", model.ErrInvalid)
	}

	err := s.db.WithContext(ctx).Exec(`
		INSERT INTO ai.gateway_billing_config (id, micros_per_credit, usd_to_cny_rate, default_sale_multiplier, updated_by, updated_at)
		VALUES (1, ?, ?::numeric, ?::numeric, ?, clock_timestamp())
		ON CONFLICT (id) DO UPDATE SET
			usd_to_cny_rate = EXCLUDED.usd_to_cny_rate,
			default_sale_multiplier = EXCLUDED.default_sale_multiplier,
			updated_by = EXCLUDED.updated_by,
			updated_at = clock_timestamp()
	`, pricing.DefaultMicrosPerCredit, fxStr, multStr, actorID).Error
	if err != nil {
		return model.BillingConfig{}, err
	}
	return s.GetBillingConfig(ctx)
}

// TariffFromPriceSpec converts a catalog/upstream PriceSpec into a unified TariffSpec.
func TariffFromPriceSpec(capType model.Capability, spec *model.PriceSpec) *model.TariffSpec {
	if spec == nil {
		return nil
	}
	cur := strings.ToUpper(strings.TrimSpace(spec.Currency))
	if cur == "" {
		cur = "USD"
	}
	useGlobalFX := cur == "USD"

	if spec.InputPerMillion > 0 || spec.OutputPerMillion > 0 {
		return &model.TariffSpec{
			Kind:                  model.TariffToken,
			Currency:              cur,
			UseGlobalFX:           useGlobalFX,
			InputPerMillion:       formatFloatClean(spec.InputPerMillion),
			CachedInputPerMillion: formatFloatClean(spec.CachedPerMillion),
			OutputPerMillion:      formatFloatClean(spec.OutputPerMillion),
		}
	}
	if spec.PerImage > 0 {
		return &model.TariffSpec{
			Kind:          model.TariffPerImage,
			Currency:      cur,
			UseGlobalFX:   useGlobalFX,
			BaseUnitPrice: formatFloatClean(spec.PerImage),
		}
	}
	if spec.PerSecond > 0 {
		return &model.TariffSpec{
			Kind:          model.TariffPerSecond,
			Currency:      cur,
			UseGlobalFX:   useGlobalFX,
			BaseUnitPrice: formatFloatClean(spec.PerSecond),
		}
	}
	if spec.PerRequest > 0 {
		return &model.TariffSpec{
			Kind:          model.TariffPerRequest,
			Currency:      cur,
			UseGlobalFX:   useGlobalFX,
			BaseUnitPrice: formatFloatClean(spec.PerRequest),
		}
	}
	if capType == model.CapabilityAudio && spec.Per1KChars > 0 {
		return &model.TariffSpec{
			Kind:          model.TariffPerRequest,
			Currency:      cur,
			UseGlobalFX:   useGlobalFX,
			BaseUnitPrice: formatFloatClean(spec.Per1KChars),
		}
	}
	return nil
}

func formatFloatClean(v float64) string {
	if v <= 0 {
		return ""
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// QuoteLogicalModel evaluates an exact pre-flight credit quote for a logical model code.
func (s *Store) QuoteLogicalModel(ctx context.Context, modelCode string, in pricing.UsageInput) (model.LogicalModel, pricing.EvalResult, error) {
	cfg, err := s.GetBillingConfig(ctx)
	if err != nil {
		return model.LogicalModel{}, pricing.EvalResult{}, err
	}
	models, err := s.ListLogicalModels(ctx, false)
	if err != nil {
		return model.LogicalModel{}, pricing.EvalResult{}, err
	}
	target := strings.TrimSpace(modelCode)
	for _, m := range models {
		if strings.EqualFold(m.Code, target) || m.ID.String() == target {
			res, err := pricing.Evaluate(m.PricingMode, m.SaleTariff, cfg, in)
			if err != nil {
				return m, pricing.EvalResult{}, err
			}
			return m, res, nil
		}
	}
	return model.LogicalModel{}, pricing.EvalResult{}, model.ErrNotFound
}

// GetRequestAnalyticsSummary aggregates revenue, cost, margin, success rate, and average latency.
func (s *Store) GetRequestAnalyticsSummary(ctx context.Context, modelFilter, stateFilter string) (model.RequestAnalyticsSummary, error) {
	var row struct {
		TotalRequests       int64
		SucceededRequests   int64
		FailedRequests      int64
		TotalChargedCredits int64
		TotalSaleMicros     int64
		TotalPurchaseMicros int64
		TotalMarginMicros   int64
		AvgLatencyMS        int64
	}
	err := s.db.WithContext(ctx).Raw(`
		SELECT count(*) AS total_requests,
		       count(*) FILTER (WHERE r.state = 'settled') AS succeeded_requests,
		       count(*) FILTER (WHERE r.state IN ('failed', 'released', 'unknown')) AS failed_requests,
		       COALESCE(sum(r.charged_credits), 0) AS total_charged_credits,
		       COALESCE(sum(r.sale_micros), 0) AS total_sale_micros,
		       COALESCE(sum(r.purchase_micros), 0) AS total_purchase_micros,
		       COALESCE(sum(r.margin_micros), 0) AS total_margin_micros,
		       COALESCE(round(avg(r.total_latency_ms))::bigint, 0) AS avg_latency_ms
		FROM ai.gateway_request r
		WHERE (? = '' OR r.model_code ILIKE '%' || ? || '%')
		  AND (? = '' OR r.state = ?)
	`, strings.TrimSpace(modelFilter), strings.TrimSpace(modelFilter), strings.TrimSpace(stateFilter), strings.TrimSpace(stateFilter)).Scan(&row).Error
	if err != nil {
		// Graceful fallback if new columns are missing in an unmigrated DB.
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.RequestAnalyticsSummary{}, nil
		}
		return model.RequestAnalyticsSummary{}, err
	}
	var rate float64
	if row.TotalRequests > 0 {
		rate = float64(row.SucceededRequests) / float64(row.TotalRequests)
	}
	return model.RequestAnalyticsSummary{
		TotalRequests:       row.TotalRequests,
		SucceededRequests:   row.SucceededRequests,
		FailedRequests:      row.FailedRequests,
		SuccessRate:         rate,
		TotalChargedCredits: row.TotalChargedCredits,
		TotalSaleMicros:     row.TotalSaleMicros,
		TotalPurchaseMicros: row.TotalPurchaseMicros,
		TotalMarginMicros:   row.TotalMarginMicros,
		AvgLatencyMS:        row.AvgLatencyMS,
	}, nil
}

// GetChannelAndCredential fetches a channel and one decrypted credential for lightweight testing.
func (s *Store) GetChannelAndCredential(ctx context.Context, channelID, credID uuid.UUID) (model.Channel, model.Credential, model.CredentialSecret, error) {
	var chRow struct {
		ID        uuid.UUID
		Slug      string
		Name      string
		PresetID  string
		APIFormat string
		BaseURL   string
		Enabled   bool
		Headers   []byte
	}
	res := s.db.WithContext(ctx).Raw(`
		SELECT id, slug, name, preset_id, api_format, base_url, enabled, headers_json AS headers
		FROM ai.channel
		WHERE id = ? AND deleted_at IS NULL
	`, channelID).Scan(&chRow)
	if res.Error != nil {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, res.Error
	}
	if res.RowsAffected == 0 {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, model.ErrNotFound
	}
	ch := model.Channel{
		ID:        chRow.ID,
		Slug:      chRow.Slug,
		Name:      chRow.Name,
		PresetID:  chRow.PresetID,
		APIFormat: model.APIFormat(chRow.APIFormat),
		BaseURL:   chRow.BaseURL,
		Enabled:   chRow.Enabled,
	}
	_ = json.Unmarshal(chRow.Headers, &ch.Headers)

	var crRow struct {
		ID             uuid.UUID
		ChannelID      uuid.UUID
		Name           string
		KeyLast4       string
		KeyFingerprint string
		KeyID          string
		Ciphertext     []byte
		State          string
	}
	crRes := s.db.WithContext(ctx).Raw(`
		SELECT id, channel_id, name, key_last4, key_fingerprint, key_id, ciphertext, state
		FROM ai.channel_credential
		WHERE channel_id = ? AND (?::uuid = '00000000-0000-0000-0000-000000000000'::uuid OR id = ?)
		ORDER BY CASE WHEN state = 'active' THEN 0 ELSE 1 END, created_at ASC
		LIMIT 1
	`, channelID, credID, credID).Scan(&crRow)
	if crRes.Error != nil {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, crRes.Error
	}
	if crRes.RowsAffected == 0 {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, model.ErrNotFound
	}
	cred := model.Credential{
		ID:             crRow.ID,
		ChannelID:      crRow.ChannelID,
		Name:           crRow.Name,
		KeyLast4:       crRow.KeyLast4,
		KeyFingerprint: crRow.KeyFingerprint,
		KeyID:          crRow.KeyID,
		Ciphertext:     crRow.Ciphertext,
		State:          model.CredentialState(crRow.State),
	}
	secret, err := s.UnsealCredential(cred)
	if err != nil {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, err
	}
	return ch, cred, secret, nil
}

// MarkCredentialVerified records the latest successful verification timestamp on a credential.
func (s *Store) MarkCredentialVerified(ctx context.Context, credID uuid.UUID) error {
	return s.db.WithContext(ctx).Exec(`
		UPDATE ai.channel_credential SET last_verified_at = clock_timestamp(), updated_at = clock_timestamp() WHERE id = ?
	`, credID).Error
}

// GetRouteTarget resolves a single route and its active channel + credential for on-demand smoke testing.
func (s *Store) GetRouteTarget(ctx context.Context, routeID uuid.UUID) (model.LogicalModelRoute, model.Channel, model.CredentialSecret, error) {
	var row struct {
		ID              uuid.UUID
		RevisionID      uuid.UUID
		ChannelID       uuid.UUID
		UpstreamModelID string
		Protocol        string
		Priority        int
		Weight          int
		Enabled         bool
	}
	res := s.db.WithContext(ctx).Raw(`
		SELECT id, revision_id, channel_id, upstream_model_id, protocol, priority, weight, enabled
		FROM ai.logical_model_route
		WHERE id = ?
	`, routeID).Scan(&row)
	if res.Error != nil {
		return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, res.Error
	}
	if res.RowsAffected == 0 {
		return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, model.ErrNotFound
	}
	ch, _, secret, err := s.GetChannelAndCredential(ctx, row.ChannelID, uuid.Nil)
	if err != nil {
		return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, err
	}
	rt := model.LogicalModelRoute{
		ID:              row.ID,
		RevisionID:      row.RevisionID,
		ChannelID:       row.ChannelID,
		ChannelName:     ch.Name,
		ChannelPresetID: ch.PresetID,
		ChannelBaseURL:  ch.BaseURL,
		UpstreamModelID: row.UpstreamModelID,
		Protocol:        model.Protocol(row.Protocol),
		Priority:        row.Priority,
		Weight:          row.Weight,
		Enabled:         row.Enabled,
	}
	return rt, ch, secret, nil
}
