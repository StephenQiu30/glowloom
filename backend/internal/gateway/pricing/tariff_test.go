package pricing

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestEvaluateTokenWithGlobalFXAndMultiplier(t *testing.T) {
	cfg := DefaultBillingConfig() // 1 credit = 0.1 CNY, 1 USD = 8 CNY, mult = 1.1
	tariff := &model.TariffSpec{
		Kind:                  model.TariffToken,
		Currency:              "USD",
		UseGlobalFX:           true,
		InputPerMillion:       "1",    // $1 / 1M -> ¥8.8 / 1M -> 88 credits / 1M
		CachedInputPerMillion: "0.25", // $0.25 / 1M
		OutputPerMillion:      "4",    // $4 / 1M -> ¥35.2 / 1M -> 352 credits / 1M
	}

	// 1M input + 1M output = $5 -> ¥40 * 1.1 = ¥44 -> 440 credits
	res, err := Evaluate(model.PricingCatalogDefault, tariff, cfg, UsageInput{
		InputTokens:  1_000_000,
		OutputTokens: 1_000_000,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.SaleMicros != 44_000_000 {
		t.Fatalf("expected 44_000_000 micros, got %d", res.SaleMicros)
	}
	if res.Credits != 440 {
		t.Fatalf("expected 440 credits, got %d", res.Credits)
	}
	if res.DisplayUnitSummary != "输入 88 / 输出 352 积分 (1M)" {
		t.Fatalf("unexpected summary: %q", res.DisplayUnitSummary)
	}
}

func TestEvaluateTokenLongContextTierAndCeiling(t *testing.T) {
	cfg := DefaultBillingConfig()
	tariff := &model.TariffSpec{
		Kind:             model.TariffToken,
		Currency:         "USD",
		UseGlobalFX:      true,
		InputPerMillion:  "2",
		OutputPerMillion: "10",
		Tiers: []model.TokenTierSpec{
			{
				InputTokensAbove: 272_000,
				InputPerMillion:  "4",
				OutputPerMillion: "15",
			},
		},
	}

	// 300,000 input (>272K -> $4/1M = $1.2) + 10,000 output ($15/1M = $0.15) = $1.35
	// $1.35 * 8 * 1.1 = ¥11.88 = 11,880,000 micros -> ceil(118.8) = 119 credits
	res, err := Evaluate(model.PricingCatalogDefault, tariff, cfg, UsageInput{
		InputTokens:  300_000,
		OutputTokens: 10_000,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.SaleMicros != 11_880_000 {
		t.Fatalf("expected 11_880_000 micros, got %d", res.SaleMicros)
	}
	if res.Credits != 119 {
		t.Fatalf("expected 119 credits (ceiling), got %d", res.Credits)
	}
}

func TestEvaluatePerImageWithOptionsAndReferenceImages(t *testing.T) {
	cfg := DefaultBillingConfig()
	tariff := &model.TariffSpec{
		Kind:              model.TariffPerImage,
		Currency:          "CNY",
		BaseUnitPrice:     "0.2",
		OptionPrices:      map[string]string{"2k": "0.4"},
		FreeRefImages:     1,
		RefImageUnitPrice: "0.1",
	}

	// 2 images @ 2k (0.8 CNY) + (3-1)=2 billable ref images (0.2 CNY) = 1.0 CNY * 1.1 = 1.1 CNY -> 11 credits
	res, err := Evaluate(model.PricingCustom, tariff, cfg, UsageInput{
		Count:          2,
		OptionKey:      "2k",
		ReferenceCount: 3,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !res.Deterministic {
		t.Fatal("expected per_image quote to be deterministic")
	}
	if res.SaleMicros != 1_100_000 || res.Credits != 11 {
		t.Fatalf("expected 1_100_000 micros / 11 credits, got %d / %d", res.SaleMicros, res.Credits)
	}
}

func TestEvaluatePerSecondVideoAndPassthroughAndFree(t *testing.T) {
	cfg := DefaultBillingConfig()

	videoTariff := &model.TariffSpec{
		Kind:          model.TariffPerSecond,
		Currency:      "CNY",
		BaseUnitPrice: "0.5",
		OptionPrices:  map[string]string{"1080p": "1.0"},
	}
	vres, err := Evaluate(model.PricingCustom, videoTariff, cfg, UsageInput{Seconds: 5, OptionKey: "1080p"})
	if err != nil {
		t.Fatalf("video error: %v", err)
	}
	// 5s * 1.0 CNY * 1.1 = 5.5 CNY -> 55 credits
	if vres.Credits != 55 {
		t.Fatalf("expected 55 credits, got %d", vres.Credits)
	}

	// Passthrough: $0.10 * 8 * 1.1 = ¥0.88 -> ceil(8.8) = 9 credits
	pres, err := Evaluate(model.PricingPassthrough, nil, cfg, UsageInput{
		UpstreamCost:     "0.10",
		UpstreamCurrency: "USD",
	})
	if err != nil {
		t.Fatalf("passthrough error: %v", err)
	}
	if pres.SaleMicros != 880_000 || pres.Credits != 9 {
		t.Fatalf("expected 880_000 / 9, got %d / %d", pres.SaleMicros, pres.Credits)
	}

	// Free mode
	fres, err := Evaluate(model.PricingFree, nil, cfg, UsageInput{InputTokens: 50000})
	if err != nil {
		t.Fatalf("free error: %v", err)
	}
	if fres.Credits != 0 || fres.SaleMicros != 0 {
		t.Fatalf("expected 0 for free mode, got %+v", fres)
	}
}

func TestIsPricingReady(t *testing.T) {
	if !IsPricingReady(model.PricingFree, nil) {
		t.Fatal("free mode should always be ready")
	}
	if !IsPricingReady(model.PricingPassthrough, nil) {
		t.Fatal("passthrough mode should always be ready")
	}
	if IsPricingReady(model.PricingCustom, nil) {
		t.Fatal("custom mode without tariff must not be ready")
	}
	if !IsPricingReady(model.PricingCustom, &model.TariffSpec{Kind: model.TariffPerRequest, BaseUnitPrice: "0.5"}) {
		t.Fatal("custom per_request with positive base price should be ready")
	}
}
