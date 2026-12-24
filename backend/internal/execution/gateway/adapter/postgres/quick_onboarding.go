package postgres

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const quickOnboardingPrefix = "quick-ark/"

func quickOnboardingGroup(scope uuid.UUID) string {
	return quickOnboardingPrefix + scope.String()
}

// PrepareFromPreset prepares one reusable keyless candidate from a reviewed catalogue version.
func (s *Store) PrepareFromPreset(ctx context.Context, req domain.QuickOnboardingInput) (OnboardingReview, error) {
	version, modelKey, ok := strings.Cut(req.PresetKey, "/")
	presetVersion, err := uuid.Parse(version)
	if !ok || err != nil || presetVersion == uuid.Nil || modelKey == "" || len(req.PresetKey) > 200 || req.ScopeID == uuid.Nil {
		return OnboardingReview{}, domain.ErrInvalid
	}
	var candidate uuid.UUID
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := s.check(ctx, tx, req.ScopeID, req.ProjectID, false); err != nil {
			return err
		}
		var row struct {
			Upstream                      string
			Driver, Estimate, QuickPreset platformdb.JSONB
		}
		result := tx.Table("catalog.provider_preset AS p").
			Select(`m.payload->>'provider_model_id' AS upstream,
		 v.payload->'config' AS driver, price.video_estimate AS estimate, price.quick_onboarding AS quick_preset`).
			Joins("JOIN LATERAL (SELECT id,payload FROM catalog.provider_preset_version WHERE preset_id=p.id ORDER BY version_no DESC LIMIT 1) v ON true").
			Joins("JOIN catalog.model_preset m ON m.preset_version_id=v.id").
			Joins(`JOIN catalog.model_price_preset price ON price.adapter_key=m.payload->>'adapter_key'
		  AND price.provider_model_id=m.payload->>'provider_model_id'`).
			Where(`v.id=? AND m.model_key=? AND p.origin='builtin' AND NOT p.archived AND NOT p.emergency_disabled
		  AND price.adapter_key='volcengine_ark' AND price.currency='CNY'
		  AND price.quick_onboarding IS NOT NULL AND price.video_estimate IS NOT NULL
		  AND m.payload->>'capability'='video.generate' AND m.payload->'modes' @> '["text2video"]'::jsonb
		  AND m.payload->>'lifecycle' IN ('active','alias') AND m.payload->>'requires_model_selection'='false'`,
				presetVersion, modelKey).
			Scan(&row)
		if result.Error != nil {
			return result.Error
		}
		var config catalog.ProviderConfig
		var profile domain.ArkVideoEstimateProfile
		var preset domain.ArkQuickOnboarding
		if result.RowsAffected != 1 || !catalog.IsSeedanceTokenModel(row.Upstream) ||
			json.Unmarshal(row.Driver, &config) != nil || config.AdapterKey != "volcengine_ark" ||
			json.Unmarshal(row.Estimate, &profile) != nil || json.Unmarshal(row.QuickPreset, &preset) != nil {
			return domain.ErrUnavailable
		}
		config.Capabilities = []string{"video"}
		config.ConcurrencyLimit, config.RateLimitPerMin = preset.Concurrency, preset.RPM
		if config.Validate() != nil {
			return domain.ErrInvalid
		}
		model, purchase, _, err := preset.SeedanceDraft(req.PresetKey, row.Upstream, profile)
		if err != nil {
			return err
		}
		if err := lockAlias(tx, model.Name); err != nil {
			return err
		}
		group := quickOnboardingGroup(req.ScopeID)
		bound := New(tx, s.actor, s.authorize)
		var existing []struct {
			ID           uuid.UUID
			Scope        uuid.UUID
			Model, Route platformdb.JSONB
		}
		result = tx.Table("ai.onboarding AS o").
			Select("o.id,m.document AS model,o.document->'route' AS route,(o.document->>'scope_id')::uuid AS scope").
			Joins("JOIN ai.model m ON m.id=o.model_id").
			Where(`m.name=? AND m.document->>'preset_key'=? AND o.deleted_at IS NULL AND o.document->'route'->>'group' LIKE ?
		  AND (m.document - ARRAY['id','price','purchase_cap'])=(?::jsonb - ARRAY['id','price','purchase_cap'])
		  AND o.document->'route'->>'upstream_model'=? AND o.document->'route'->>'base_url'=?
		  AND (o.state='verifying' OR (o.state='active' AND `+activeOnboardingRoute+`)
		   OR (o.state='prepared' AND o.document->>'scope_id'=? AND o.document->>'project_id'=?
               AND o.document->'plan'->>'method' IN (?,?)))`,
				model.Name, req.PresetKey, quickOnboardingPrefix+"%", platformdb.MarshalJSONB(model, "{}"), row.Upstream, config.BaseURL, req.ScopeID.String(), req.ProjectID.String(), application.ArkKeyVerification, application.ReadOnlyKeyVerification).
			Order("CASE o.state WHEN 'active' THEN 0 WHEN 'verifying' THEN 1 ELSE 2 END, o.created_at, o.id").
			Scan(&existing)
		if result.Error != nil {
			return result.Error
		}
		for _, saved := range existing {
			var prior domain.Model
			var route domain.Route
			if json.Unmarshal(saved.Model, &prior) != nil || json.Unmarshal(saved.Route, &route) != nil {
				return domain.ErrInvalid
			}
			if quickModelID(prior) == prior.ID && quickArkRoute(application.Onboarding{Scope: saved.Scope, Route: route}, prior) {
				candidate = saved.ID
				return nil
			}
		}
		// Keep the original immutable candidate on replay, including older rows without source metadata.
		// A fresh release captures the effective supplier evidence and a distinct model identity.
		official, err := resolvePresetPrice(tx, req.PresetKey, preset.Resolution)
		if err != nil {
			return err
		}
		if official.Output != purchase.Output {
			return domain.ErrConflict
		}
		purchase = official
		if preset.SaleMicrosPerMillion > 0 {
			model.Price = domain.CustomPrice(model.Price)
		} else {
			model.Price = official
		}
		model.ID = quickModelID(model)
		if err := bound.StageModel(ctx, model); err != nil {
			return err
		}
		// A rolled-back release can be verified again using the same immutable terms.
		if err := tx.Table("ai.model").Where("id=? AND NOT enabled AND NOT draft", model.ID).Update("draft", true).Error; err != nil {
			return err
		}
		candidate = uuid.New()
		return bound.PrepareOnboarding(ctx, application.Onboarding{
			Scope: req.ScopeID, Project: req.ProjectID, Verification: application.ReadOnlyKeyVerification, Concurrency: preset.Concurrency, RPM: preset.RPM,
			Route: domain.Route{ID: candidate, ModelID: model.ID, Supplier: uuid.NewSHA1(uuid.NameSpaceURL, []byte(group)),
				Group: group, BaseURL: config.BaseURL, UpstreamModel: row.Upstream, Protocol: model.Protocol,
				Purchase: purchase, DriverConfig: mustJSON(config)},
		})
	})
	if err != nil {
		return OnboardingReview{}, err
	}
	return s.ReviewOnboarding(ctx, candidate)
}

// Quick releases have content-addressed model IDs across both legacy and source-aware contracts.
func quickModelID(model domain.Model) uuid.UUID {
	model.ID = uuid.Nil
	return uuid.NewSHA1(uuid.NameSpaceURL, mustJSON(model))
}

func quickArkRoute(in application.Onboarding, model domain.Model) bool {
	group := quickOnboardingGroup(in.Scope)
	return model.PresetKey != "" && model.VideoMetering != nil &&
		model.Name == in.Route.UpstreamModel && catalog.IsSeedanceTokenModel(in.Route.UpstreamModel) &&
		in.Replacement == uuid.Nil && in.Route.Group == group &&
		in.Route.Supplier == uuid.NewSHA1(uuid.NameSpaceURL, []byte(group))
}
