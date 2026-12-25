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
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/pricing"
)

// GetBillingConfig returns the platform-level billing benchmark.
// Falls back to defaults (1 credit = 0.1 CNY, 1 USD = 8 CNY, multiplier 1.1)
// if the table has not been seeded yet.
func (s *Store) GetBillingConfig(ctx context.Context) (model.BillingConfig, error) {
	var rec billingConfigRecord
	err := s.db.WithContext(ctx).
		Where("id = ?", 1).
		Take(&rec).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) || strings.Contains(err.Error(), "gateway_billing_config") {
			return pricing.DefaultBillingConfig(), nil
		}
		return model.BillingConfig{}, err
	}
	updatedAt := rec.UpdatedAt
	return model.BillingConfig{
		MicrosPerCredit:       rec.MicrosPerCredit,
		USDToCNYRate:          trimDecimalString(rec.USDToCNYRate),
		DefaultSaleMultiplier: trimDecimalString(rec.DefaultSaleMultiplier),
		UpdatedBy:             rec.UpdatedBy,
		UpdatedAt:             &updatedAt,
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

	now := time.Now().UTC()
	rec := billingConfigRecord{
		ID:                    1,
		MicrosPerCredit:       pricing.DefaultMicrosPerCredit,
		USDToCNYRate:          fxStr,
		DefaultSaleMultiplier: multStr,
		UpdatedBy:             actorID,
		UpdatedAt:             now,
	}
	err := s.db.WithContext(ctx).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"usd_to_cny_rate":         fxStr,
				"default_sale_multiplier": multStr,
				"updated_by":              actorID,
				"updated_at":              now,
			}),
		}).
		Create(&rec).Error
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
			// This legacy flat calculator cannot represent a signed creation quote.
			if !m.PricingReady || m.PublishedMedia != nil || m.PublishedChat != nil {
				return m, pricing.EvalResult{}, model.ErrUnavailable
			}
			res, err := pricing.Evaluate(m.PricingMode, m.SaleTariff, cfg, in)
			if err != nil {
				return m, pricing.EvalResult{}, err
			}
			return m, res, nil
		}
	}
	return model.LogicalModel{}, pricing.EvalResult{}, model.ErrNotFound
}

// GetRequestAnalyticsSummary aggregates revenue, cost, margin, success rate, and average latency
// across the unified ai.gateway_request_history view (covering both gateway_request and paid ai.request rows).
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
	q := s.db.WithContext(ctx).
		Table("ai.gateway_request_history AS r").
		Select(
			"count(*) AS total_requests",
			"count(*) FILTER (WHERE r.state = 'settled') AS succeeded_requests",
			"count(*) FILTER (WHERE r.state IN ('failed', 'released', 'unknown')) AS failed_requests",
			"COALESCE(sum(r.charged_credits), 0) AS total_charged_credits",
			"COALESCE(sum(r.charged_credits * 100000), 0) AS total_sale_micros",
			"COALESCE(sum(COALESCE((SELECT sum(a.purchase_micros) FROM ai.gateway_attempt_history a WHERE a.request_id = r.id), 0)), 0) AS total_purchase_micros",
			"COALESCE(sum((r.charged_credits * 100000) - COALESCE((SELECT sum(a.purchase_micros) FROM ai.gateway_attempt_history a WHERE a.request_id = r.id), 0)), 0) AS total_margin_micros",
			"COALESCE(round(avg(r.total_latency_ms))::bigint, 0) AS avg_latency_ms",
		)
	if mf := strings.TrimSpace(modelFilter); mf != "" {
		q = q.Where("r.model_code ILIKE ?", "%"+mf+"%")
	}
	if sf := strings.TrimSpace(stateFilter); sf != "" {
		q = q.Where("r.state = ?", sf)
	}
	if err := q.Scan(&row).Error; err != nil {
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
	var chRec channelRecord
	err := s.db.WithContext(ctx).
		Where("id = ? AND deleted_at IS NULL", channelID).
		Take(&chRec).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Channel{}, model.Credential{}, model.CredentialSecret{}, model.ErrNotFound
		}
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, err
	}
	ch := model.Channel{
		ID:        chRec.ID,
		Slug:      chRec.Slug,
		Name:      chRec.Name,
		PresetID:  chRec.PresetID,
		APIFormat: model.APIFormat(chRec.APIFormat),
		BaseURL:   chRec.BaseURL,
		Enabled:   chRec.Enabled,
	}
	_ = json.Unmarshal(chRec.HeadersJSON, &ch.Headers)

	var crRec channelCredentialRecord
	crQuery := s.db.WithContext(ctx).
		Where("channel_id = ?", channelID)
	if credID != uuid.Nil {
		crQuery = crQuery.Where("id = ?", credID)
	}
	err = crQuery.
		Order("CASE WHEN state = 'active' THEN 0 ELSE 1 END, created_at ASC").
		Take(&crRec).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Channel{}, model.Credential{}, model.CredentialSecret{}, model.ErrNotFound
		}
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, err
	}
	cred := model.Credential{
		ID:             crRec.ID,
		ChannelID:      crRec.ChannelID,
		Name:           crRec.Name,
		KeyLast4:       crRec.KeyLast4,
		KeyFingerprint: crRec.KeyFingerprint,
		KeyID:          crRec.KeyID,
		Ciphertext:     crRec.Ciphertext,
		State:          model.CredentialState(crRec.State),
	}
	secret, err := s.UnsealCredential(cred)
	if err != nil {
		return model.Channel{}, model.Credential{}, model.CredentialSecret{}, err
	}
	return ch, cred, secret, nil
}

// MarkCredentialVerified records the latest successful verification timestamp on a credential.
func (s *Store) MarkCredentialVerified(ctx context.Context, credID uuid.UUID) error {
	now := time.Now().UTC()
	return s.db.WithContext(ctx).
		Model(&channelCredentialRecord{}).
		Where("id = ?", credID).
		Updates(map[string]any{
			"last_verified_at": now,
			"updated_at":       now,
		}).Error
}

// GetRouteTarget resolves a single route and its active channel + credential for on-demand smoke testing.
func (s *Store) GetRouteTarget(ctx context.Context, routeID uuid.UUID) (model.LogicalModelRoute, model.Channel, model.CredentialSecret, error) {
	var rtRec logicalModelRouteRecord
	err := s.db.WithContext(ctx).
		Where("id = ?", routeID).
		Take(&rtRec).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, model.ErrNotFound
		}
		return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, err
	}
	ch, _, secret, err := s.GetChannelAndCredential(ctx, rtRec.ChannelID, uuid.Nil)
	if err != nil {
		return model.LogicalModelRoute{}, model.Channel{}, model.CredentialSecret{}, err
	}
	rt := model.LogicalModelRoute{
		ID:              rtRec.ID,
		RevisionID:      rtRec.RevisionID,
		ChannelID:       rtRec.ChannelID,
		ChannelName:     ch.Name,
		ChannelPresetID: ch.PresetID,
		ChannelBaseURL:  ch.BaseURL,
		UpstreamModelID: rtRec.UpstreamModelID,
		Protocol:        model.Protocol(rtRec.Protocol),
		Priority:        rtRec.Priority,
		Weight:          rtRec.Weight,
		Enabled:         rtRec.Enabled,
	}
	return rt, ch, secret, nil
}
