package postgres

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// PrepareModelOnboarding creates the model, its prices and verification candidate together.
// The candidate retains the original command hash so a retry survives catalogue price changes.
func (s *Store) PrepareModelOnboarding(ctx context.Context, in application.PrepareOnboardingInput) (OnboardingReview, error) {
	var review OnboardingReview
	if in.Model.ID == uuid.Nil || in.Route.ID == uuid.Nil || in.Model.ID != in.Route.ModelID || in.Scope == uuid.Nil ||
		in.Route.Credential != uuid.Nil || in.Replacement != uuid.Nil || in.Model.Price.Source != nil ||
		in.Route.Purchase.Source != nil || in.SaleOverride != nil && in.SaleOverride.Source != nil {
		return review, domain.ErrInvalid
	}
	if in.Verification == "" {
		in.Verification = application.DefaultOnboardingVerification(in.Model.Protocol)
	}
	command, err := domain.CanonicalJSON(mustJSON(in))
	if err != nil {
		return review, err
	}
	hash := domain.Digest(command)
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := s.check(ctx, tx, in.Scope, in.Project, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai-prepare/"+in.Route.ID.String()).Error; err != nil {
			return err
		}
		var existing struct {
			Hash    string
			Retired bool
		}
		prior := tx.Raw("SELECT COALESCE(document->>'preparation_hash','') AS hash,deleted_at IS NOT NULL AS retired FROM ai.onboarding WHERE id=?", in.Route.ID).Scan(&existing)
		if prior.Error != nil {
			return prior.Error
		}
		bound := New(tx, s.actor, s.authorize)
		if prior.RowsAffected > 0 {
			if existing.Retired || existing.Hash != hash {
				return domain.ErrConflict
			}
		} else {
			if err := setOnboardingPrices(tx, &in); err != nil {
				return err
			}
			if err := bound.stageModel(ctx, in.Model, false); err != nil {
				return err
			}
			if err := bound.prepareRouteOnboarding(ctx, in.Onboarding, hash); err != nil {
				return err
			}
		}
		review, err = bound.ReviewOnboarding(ctx, in.Route.ID)
		return err
	})
	return review, err
}

func setOnboardingPrices(tx *gorm.DB, in *application.PrepareOnboardingInput) error {
	purchase := domain.CustomPrice(in.Route.Purchase)
	if in.Model.PresetKey != "" {
		rows, err := readModelPresetDocuments(tx, in.Model.PresetKey, true)
		if err != nil {
			return err
		}
		if len(rows) != 1 {
			return domain.ErrUnavailable
		}
		var preset accountPreset
		if err := json.Unmarshal(rows[0], &preset); err != nil {
			return err
		}
		in.Route.BaseURL = cmp.Or(in.Route.BaseURL, preset.BaseURL)
		in.Route.UpstreamModel = cmp.Or(in.Route.UpstreamModel, preset.Upstream)
		if in.Route.Protocol == "media" && len(in.Route.DriverConfig) == 0 {
			in.Route.DriverConfig = preset.probeRoute().DriverConfig
		}
		if preset.Upstream == catalog.VolcengineArkAudioModel {
			var config catalog.ProviderConfig
			if decodeRouteDriver(in.Route.DriverConfig, &config) != nil {
				return domain.ErrInvalid
			}
			config.TimeoutSeconds = 720
			in.Route.DriverConfig = mustJSON(config)
		}
		if err := preset.bindContract(&in.Model, in.Route); err != nil {
			return err
		}
		resolution := ""
		if in.Model.VideoMetering != nil {
			resolution = in.Model.VideoMetering.Resolution
		}
		purchase, err = preset.price(resolution)
		if err != nil {
			return err
		}
		if in.ExpectedSnapshot != "" && in.ExpectedSnapshot != purchase.Source.Snapshot {
			return domain.ErrConflict
		}
	} else if in.ExpectedSnapshot != "" {
		return domain.ErrInvalid
	}
	purchase.Multiplier = cmp.Or(purchase.Multiplier, "1")
	purchase.Discount = cmp.Or(purchase.Discount, "1")
	if purchase.Validate() != nil || purchase.ExplicitFree {
		return domain.ErrInvalid
	}
	sale := purchase
	sale.Multiplier, sale.Discount = "1", "1"
	if in.SaleOverride != nil {
		sale = domain.CustomPrice(*in.SaleOverride)
		if !purchase.SameSaleMeter(sale) {
			return domain.ErrInvalid
		}
	}
	sale.Multiplier = cmp.Or(in.Multiplier, sale.Multiplier, "1")
	sale.Discount = cmp.Or(in.Discount, sale.Discount, "1")
	in.Model.Price = sale
	in.Route.Purchase = purchase
	if in.Model.PresetKey != "" && in.Model.PurchaseCap == 0 {
		var err error
		in.Model.PurchaseCap, err = presetPurchaseBound(in.Model, purchase)
		if err != nil {
			return err
		}
	}
	if in.Model.Validate() != nil {
		return domain.ErrInvalid
	}
	// A read-only credential check cannot make a model dispatchable above its configured procurement limit.
	bound, err := application.PurchaseBound(in.Model, purchase)
	if err != nil {
		return err
	}
	if bound > in.Model.PurchaseCap || purchase.MediaTariff != nil && purchase.MediaTariff.UsesAuthorizedCeiling() && in.Model.PurchaseCap == 0 {
		return domain.ErrBudget
	}
	return nil
}

func presetPurchaseBound(model domain.Model, price domain.Price) (int64, error) {
	if price.MediaTariff != nil && price.MediaTariff.UsesAuthorizedCeiling() {
		// This remains an internal purchase bound for providers without a
		// terminal usage ceiling. The customer quote uses the model's estimate.
		return 10_000_000, nil
	}
	return application.PurchaseBound(model, price)
}

type onboardingPreset struct {
	presetPrice
	Modes  []string `json:"modes"`
	Fields []struct {
		Field string `json:"field"`
		domain.Parameter
	} `json:"fields"`
}

// protocols lists the native combinations prepared from the supplier catalogue.
// Additional custom protocol contracts use the explicit onboarding path.
func (p presetPrice) protocols() []string {
	if p.Capability == domain.EmbeddingCapability {
		return []string{domain.EmbeddingProtocol}
	}
	if p.Capability != "text.generate" {
		return []string{"media"}
	}
	switch p.Adapter {
	case "anthropic":
		return []string{"messages"}
	case "openai":
		return []string{"responses"}
	default:
		return []string{"chat"}
	}
}

func (p onboardingPreset) bindContract(model *domain.Model, route domain.Route) error {
	if model.Protocol != route.Protocol || !slices.Contains(p.protocols(), model.Protocol) || route.UpstreamModel != p.Upstream ||
		strings.TrimSuffix(route.BaseURL, "/") != strings.TrimSuffix(p.BaseURL, "/") {
		return domain.ErrInvalid
	}
	if p.Capability == domain.EmbeddingCapability {
		if p.Adapter != "volcengine_ark" || route.BaseURL != domain.EmbeddingBaseURL || route.UpstreamModel != domain.EmbeddingModel || model.Capability != domain.EmbeddingCapability {
			return domain.ErrInvalid
		}
		return nil
	}
	if p.Capability == "text.generate" {
		endpoint, supported := application.KeyEndpointFor(route)
		if !supported || endpoint.Provider != p.Adapter || model.Capability != "" && model.Capability != p.Capability ||
			model.VideoMetering != nil || len(model.Parameters)+len(model.Modes) != 0 {
			return domain.ErrInvalid
		}
		for _, field := range p.Fields {
			if field.Field == "max_tokens" && field.Max != nil && float64(model.MaxOutput) > *field.Max {
				return domain.ErrInvalid
			}
		}
		return nil
	}
	if model.Protocol != "media" || model.Capability != p.Capability || len(model.Modes) == 0 {
		return domain.ErrInvalid
	}
	for _, mode := range model.Modes {
		if !slices.Contains(p.Modes, mode) {
			return domain.ErrInvalid
		}
	}
	var driver catalog.ProviderConfig
	if decodeRouteDriver(route.DriverConfig, &driver) != nil || driver.AdapterKey != p.Adapter {
		return domain.ErrInvalid
	}
	if (p.Video != nil) != (model.VideoMetering != nil) {
		return domain.ErrInvalid
	}
	if model.VideoMetering != nil && !p.approvesVideo(model) {
		return domain.ErrInvalid
	}
	// Only the fields the installed driver accepts can reach the upstream.
	// Fill omitted fields from the model's catalogue rather than widening its contract.
	fields := make(map[string]domain.Parameter)
	for _, field := range p.Fields {
		if slices.Contains(driver.ParameterFields(model.Capability), field.Field) {
			fields[field.Field] = field.Parameter
		}
	}
	if model.VideoMetering != nil {
		for _, key := range []string{"aspect_ratio", "duration_ms", "resolution", "ratio", "duration"} {
			delete(fields, key)
		}
		for _, key := range []string{"resolution", "ratio", "duration"} {
			fields[key] = model.Parameters[key]
		}
	}
	for key, field := range model.Parameters {
		approved, ok := fields[key]
		if !ok {
			return domain.ErrInvalid
		}
		got, err := domain.CanonicalJSON(mustJSON(field))
		want, otherErr := domain.CanonicalJSON(mustJSON(approved))
		if err != nil || otherErr != nil || !bytes.Equal(got, want) {
			return domain.ErrInvalid
		}
	}
	model.Parameters = fields
	return nil
}

func (p onboardingPreset) approvesVideo(model *domain.Model) bool {
	meter := model.VideoMetering
	rate, ok := p.Video.Resolutions[meter.Resolution]
	if !ok || meter.FramesPerSecond != p.Video.FramesPerSecond || meter.PixelsPerToken != p.Video.PixelsPerToken ||
		meter.MinimumTokens != 0 || len(meter.Geometries) == 0 ||
		meter.MaxReferenceSeconds != 0 && (meter.MinReferenceSeconds != p.Video.MinReferenceSeconds ||
			meter.MaxReferenceSeconds != p.Video.MaxReferenceSeconds || meter.ReferenceFloorNumerator != p.Video.ReferenceFloorNumerator ||
			meter.ReferenceFloorDenominator != p.Video.ReferenceFloorDenominator) {
		return false
	}
	for ratio, geometry := range meter.Geometries {
		if actual, found := rate.Geometries[ratio]; !found || geometry != actual {
			return false
		}
	}
	duration := model.Parameters["duration"]
	resolution := model.Parameters["resolution"]
	ratio := model.Parameters["ratio"]
	if duration.Min == nil || duration.Max == nil || *duration.Min < float64(p.Video.MinOutputSeconds) || *duration.Max > float64(p.Video.MaxOutputSeconds) ||
		len(ratio.Enum) != len(meter.Geometries) {
		return false
	}
	if len(meter.Resolutions) == 0 {
		if len(resolution.Enum) != 1 || string(resolution.Enum[0]) != string(mustJSON(meter.Resolution)) {
			return false
		}
	} else {
		if len(resolution.Enum) != len(meter.Resolutions) {
			return false
		}
		for _, option := range resolution.Enum {
			var name string
			if json.Unmarshal(option, &name) != nil || p.Video.Resolutions[name].Geometries == nil ||
				!bytes.Equal(mustJSON(meter.Resolutions[name]), mustJSON(p.Video.Resolutions[name].Geometries)) {
				return false
			}
		}
	}
	for _, option := range ratio.Enum {
		var name string
		if json.Unmarshal(option, &name) != nil {
			return false
		}
		if _, exists := meter.Geometries[name]; !exists {
			return false
		}
	}
	return true
}
