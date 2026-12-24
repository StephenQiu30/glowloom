package postgres

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const maxPriceCandidateBatch = 1000

// ListOpenRouterModelIDs returns configured text models whose flat token pricing can be normalized.
func (s *Store) ListOpenRouterModelIDs(ctx context.Context) ([]string, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("read OpenRouter price sync models: unavailable catalog store")
	}
	db := s.db.WithContext(ctx)
	presetQuery := db.Table("catalog.model_preset AS model").
		Select("model.payload->>'provider_model_id' AS provider_model_id").
		Joins("JOIN catalog.provider_preset_version AS version ON version.id = model.preset_version_id").
		Joins("JOIN catalog.provider_preset AS preset ON preset.id = version.preset_id AND preset.origin = 'builtin'").
		Where("version.payload->'config'->>'adapter_key' = 'openrouter' AND model.payload->>'capability' = 'text.generate' AND version.version_no = (SELECT max(version_no) FROM catalog.provider_preset_version WHERE preset_id = preset.id)")
	providerQuery := db.Table("catalog.provider AS provider").
		Select("version.provider_model_id").
		Joins("JOIN catalog.model_profile AS model ON model.provider_id = provider.id AND model.capability = 'text.generate' AND NOT model.is_delete").
		Joins("JOIN catalog.model_profile_version AS version ON version.id = model.current_version_id AND NOT version.is_delete").
		Where("provider.adapter_key = 'openrouter' AND NOT provider.is_delete")
	pricePresetQuery := db.Table("catalog.model_price_preset AS preset").
		Select("version.provider_model_id").
		Joins("JOIN catalog.provider AS provider ON provider.adapter_key = preset.adapter_key AND NOT provider.is_delete").
		Joins("JOIN catalog.model_profile AS model ON model.provider_id = provider.id AND model.capability = 'text.generate' AND NOT model.is_delete").
		Joins("JOIN catalog.model_profile_version AS version ON version.id = model.current_version_id AND version.provider_model_id = preset.provider_model_id AND NOT version.is_delete").
		Where("preset.adapter_key = 'openrouter'")
	var modelIDs []string
	result := db.Table("(? UNION ? UNION ?) AS configured", presetQuery, providerQuery, pricePresetQuery).
		Select("provider_model_id").
		Order("provider_model_id").
		Limit(maxPriceCandidateBatch + 1).
		Scan(&modelIDs)
	if result.Error != nil {
		return nil, fmt.Errorf("read OpenRouter price sync models: %w", result.Error)
	}
	if len(modelIDs) > maxPriceCandidateBatch {
		return nil, fmt.Errorf("OpenRouter price sync model allowlist exceeds limit")
	}
	seen := make(map[string]struct{}, len(modelIDs))
	allowlist := make([]string, 0, len(modelIDs)+domain.MaxPresetModels)
	for _, modelID := range modelIDs {
		seen[modelID] = struct{}{}
		allowlist = append(allowlist, modelID)
	}
	if len(allowlist) > maxPriceCandidateBatch {
		return nil, fmt.Errorf("OpenRouter price sync model allowlist exceeds limit")
	}
	slices.Sort(allowlist)
	return allowlist, nil
}

// UpsertPriceCandidates stores public-source proposals without changing billable prices.
func (s *Store) UpsertPriceCandidates(ctx context.Context, candidates []domain.PriceCandidate) (int, error) {
	if s == nil || s.db == nil || len(candidates) > maxPriceCandidateBatch {
		return 0, fmt.Errorf("invalid price candidate batch")
	}
	changed := 0
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, candidate := range candidates {
			if candidate.Validate() != nil || !supportedPriceCandidateAdapter(candidate.AdapterKey) ||
				candidate.Status != domain.PriceCandidatePendingReview && candidate.Status != domain.PriceCandidateNeedsReview {
				return fmt.Errorf("invalid public price candidate")
			}
			var unit *string
			if candidate.Unit != nil {
				u := string(*candidate.Unit)
				unit = &u
			}
			var rule *platformdb.JSONB
			if len(candidate.Rule) > 0 {
				r := platformdb.JSONB(candidate.Rule)
				rule = &r
			}
			result := tx.Clauses(clause.OnConflict{
				Columns: []clause.Column{
					{Name: "adapter_key"},
					{Name: "provider_model_id"},
					{Name: "source_hash"},
					{Name: "parser_version"},
				},
				DoUpdates: clause.Assignments(map[string]any{
					"source_fetched_at": gorm.Expr("GREATEST(catalog.model_price_candidate.source_fetched_at, EXCLUDED.source_fetched_at)"),
				}),
			}).Create(&priceCandidateUpsertRow{
				ID:              candidate.ID,
				AdapterKey:      candidate.AdapterKey,
				ProviderModelID: candidate.ProviderModelID,
				SourceURL:       candidate.SourceURL,
				SourceHash:      candidate.SourceHash,
				ParserVersion:   candidate.ParserVersion,
				SourceFetchedAt: candidate.SourceFetchedAt,
				Currency:        candidate.Currency,
				Unit:            unit,
				Rule:            rule,
				SourcePricing:   platformdb.JSONB(candidate.SourcePricing),
				Status:          string(candidate.Status),
			})
			if result.Error != nil {
				return fmt.Errorf("upsert public price candidate: %w", result.Error)
			}
			changed += int(result.RowsAffected)
		}
		return nil
	})
	if err != nil {
		return 0, fmt.Errorf("persist OpenRouter price candidates: %w", err)
	}
	return changed, nil
}

func supportedPriceCandidateAdapter(adapter string) bool {
	switch adapter {
	case "openrouter", "openai", "deepseek", "volcengine_ark":
		return true
	default:
		return false
	}
}

func lockPriceCandidateForPublication(tx *gorm.DB, candidateID, modelID uuid.UUID, price domain.PriceRuleVersion) error {
	if tx == nil || candidateID == uuid.Nil || modelID == uuid.Nil || price.ModelID != modelID {
		return application.ErrInvalidPublishPriceRule
	}
	var row struct {
		Status, AdapterKey, ProviderModelID string
		SourceMatches, CurrencyMatches      bool
		UnitMatches, RuleMatches            bool
	}
	result := tx.Table("catalog.model_price_candidate AS candidate").
		Select(`candidate.status, provider.adapter_key, version.provider_model_id,
			candidate.source_url = ? AS source_matches, candidate.currency::text = ? AS currency_matches,
			(candidate.status = 'needs_review' OR candidate.unit IS NULL OR candidate.unit = ?) AS unit_matches,
			(candidate.status = 'needs_review' OR candidate.rule = ?::jsonb) AS rule_matches`,
			price.SourceURL, price.Currency, string(price.Unit), string(price.Rule)).
		Joins("JOIN catalog.model_profile AS model ON model.id = ? AND NOT model.is_delete", modelID).
		Joins("JOIN catalog.provider AS provider ON provider.id = model.provider_id AND NOT provider.is_delete").
		Joins("JOIN catalog.model_profile_version AS version ON version.id = model.current_version_id AND NOT version.is_delete").
		Where("candidate.id = ? AND candidate.adapter_key = provider.adapter_key AND candidate.provider_model_id = version.provider_model_id", candidateID).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "candidate"}}).
		Scan(&row)
	if result.Error != nil {
		return fmt.Errorf("lock price candidate: %w", result.Error)
	}
	if result.RowsAffected != 1 ||
		row.Status != string(domain.PriceCandidatePendingReview) && row.Status != string(domain.PriceCandidateNeedsReview) ||
		!row.SourceMatches || !row.CurrencyMatches || !row.UnitMatches || !row.RuleMatches || !supportedPriceCandidateAdapter(row.AdapterKey) || row.ProviderModelID == "" {
		return application.ErrInvalidPublishPriceRule
	}
	return nil
}

func markPriceCandidatePublished(tx *gorm.DB, candidateID uuid.UUID, procurement domain.PriceRuleVersion, priceVersionID, actorID uuid.UUID, reviewedAt time.Time) error {
	if tx == nil || candidateID == uuid.Nil || procurement.ModelID == uuid.Nil || priceVersionID == uuid.Nil || actorID == uuid.Nil || reviewedAt.IsZero() {
		return application.ErrInvalidPublishPriceRule
	}
	result := tx.Table("catalog.model_price_candidate").
		Where("id = ? AND status IN ? AND published_price_version_id IS NULL", candidateID, []string{"pending_review", "needs_review"}).
		Updates(map[string]any{
			"status":                     "published",
			"unit":                       string(procurement.Unit),
			"rule":                       platformdb.JSONB(procurement.Rule),
			"published_price_version_id": priceVersionID,
			"reviewed_by":                actorID,
			"reviewed_at":                reviewedAt.UTC(),
		})
	if result.Error != nil {
		return fmt.Errorf("mark price candidate published: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return application.ErrInvalidPublishPriceRule
	}
	return nil
}

type priceCandidateUpsertRow struct {
	ID              uuid.UUID         `gorm:"column:id"`
	AdapterKey      string            `gorm:"column:adapter_key"`
	ProviderModelID string            `gorm:"column:provider_model_id"`
	SourceURL       string            `gorm:"column:source_url"`
	SourceHash      string            `gorm:"column:source_hash"`
	ParserVersion   string            `gorm:"column:parser_version"`
	SourceFetchedAt time.Time         `gorm:"column:source_fetched_at"`
	Currency        string            `gorm:"column:currency"`
	Unit            *string           `gorm:"column:unit"`
	Rule            *platformdb.JSONB `gorm:"column:rule;type:jsonb"`
	SourcePricing   platformdb.JSONB  `gorm:"column:source_pricing;type:jsonb"`
	Status          string            `gorm:"column:status"`
}

func (priceCandidateUpsertRow) TableName() string { return "catalog.model_price_candidate" }
