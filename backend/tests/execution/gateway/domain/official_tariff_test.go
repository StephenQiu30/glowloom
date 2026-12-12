package domain_test

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestTextTariffTiersUseTotalInputAndBoundAllPossibleBands(t *testing.T) {
	price := domain.Price{
		Currency: "USD", FX: "7.25", Multiplier: "1", Discount: "1",
		TextTariff: &domain.TextTariff{MaxInput: 200000, Tiers: []domain.TextTier{
			{FromInput: 0, TextRates: domain.TextRates{Input: "6", CacheRead: "1", CacheWrite: "10", Output: "2"}},
			{FromInput: 32001, TextRates: domain.TextRates{Input: "4", CacheRead: "0.2", CacheWrite: "5", Output: "3", Reasoning: "4"}},
		}},
	}
	cost, err := price.Cost(domain.Usage{Input: 32001, CacheRead: 32000, Output: 10, Reasoning: 5})
	require.NoError(t, err)
	require.EqualValues(t, 46683, cost)
	cost, err = price.Cost(domain.Usage{Input: 32000, CacheRead: 32000, Output: 10, Reasoning: 5})
	require.NoError(t, err)
	require.EqualValues(t, 232145, cost)
	bound, err := price.UpperCost(32001, 10)
	require.NoError(t, err)
	require.EqualValues(t, 2320218, bound)
	_, err = price.Cost(domain.Usage{Input: 200001})
	require.ErrorIs(t, err, domain.ErrUnknown)
}

func TestTextTariffPeakUsesFrozenEvidenceAndSupplierCalendar(t *testing.T) {
	price := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1",
		TextTariff: &domain.TextTariff{
			Tiers:    []domain.TextTier{{TextRates: domain.TextRates{Input: "2", CacheRead: "0.04", CacheWrite: "2", Output: "8"}}},
			OffPeak:  &domain.TextRates{Input: "1", CacheRead: "0.02", CacheWrite: "1", Output: "4"},
			Schedule: "ark_weekday_cn",
		}}
	usage := domain.Usage{Input: 1000, CacheRead: 500, Output: 100}
	_, err := price.Cost(usage)
	require.ErrorIs(t, err, domain.ErrUnknown)
	// 1 Oct 2026, 09:01 in Beijing. DeepSeek direct observes the holiday.
	usage.BillingStartedAt = time.Date(2026, 10, 1, 1, 1, 0, 0, time.UTC)
	usage.BillingReceivedAt = usage.BillingStartedAt.Add(time.Second)
	peak, err := price.Cost(usage)
	require.NoError(t, err)
	require.EqualValues(t, 1820, peak)
	price.TextTariff.Schedule = "deepseek_cn_2026"
	offPeak, err := price.Cost(usage)
	require.NoError(t, err)
	require.EqualValues(t, peak/2, offPeak)
	price.TextTariff.Schedule = "ark_weekday_cn"
	usage.BillingStartedAt = usage.BillingStartedAt.Add(-2 * time.Minute)
	_, err = price.Cost(usage)
	require.ErrorIs(t, err, domain.ErrUnknown)
}

func TestOfficialMediaTariffCostsAndCaps(t *testing.T) {
	price := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1",
		MediaTariff: &domain.MediaTariff{Meter: domain.SpeechCharacters, UnitPrice: "3", UnitSize: 10000, MaxQuantity: 16384},
	}
	amount, err := price.Cost(domain.Usage{Characters: 334})
	require.NoError(t, err)
	require.EqualValues(t, 100200, amount)
	credits, err := domain.Credits(amount)
	require.NoError(t, err)
	require.EqualValues(t, 2, credits)
	price.MediaTariff = &domain.MediaTariff{Meter: domain.OriginalAudioSeconds, UnitPrice: "1", UnitSize: 60, MaxQuantity: 120}
	amount, err = price.Cost(domain.Usage{OriginalSeconds: "60.0000000000000000001"})
	require.NoError(t, err)
	require.EqualValues(t, 1000001, amount)
	_, err = price.Cost(domain.Usage{OriginalSeconds: "120.0001"})
	require.ErrorIs(t, err, domain.ErrUnknown)
	bound, err := price.UpperCost(0, 0)
	require.NoError(t, err)
	require.EqualValues(t, 2000000, bound)

	price.MediaTariff = &domain.MediaTariff{Meter: domain.ArkImagePixels, MaxQuantity: 8, Image: &domain.ImagePixelTariff{
		Tiers:               []domain.ImagePixelTier{{MaxPixels: 2610000, UnitPrice: "0.30"}, {UnitPrice: "0.60"}},
		FreeReferenceImages: 1, ReferenceUnitPrice: "0.02",
	}}
	amount, err = price.Cost(domain.Usage{ImagePixels: [32]int64{2610000}, ReferenceImages: 3})
	require.NoError(t, err)
	require.EqualValues(t, 340000, amount)
	bound, err = price.ImageUpperCost(3, 1, false)
	require.NoError(t, err)
	require.EqualValues(t, 640000, bound)
	_, err = price.Cost(domain.Usage{ReferenceImages: 3})
	require.ErrorIs(t, err, domain.ErrUnknown)
}

func TestArkImageTariffIncludesFirstReferenceAndThirdPixelTier(t *testing.T) {
	price := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1", MediaTariff: &domain.MediaTariff{
		Meter: domain.ArkImagePixels, MaxQuantity: 10, Image: &domain.ImagePixelTariff{
			Tiers:              []domain.ImagePixelTier{{MaxPixels: 2610000, UnitPrice: "0.13"}, {MaxPixels: 4630000, UnitPrice: "0.23"}, {MaxPixels: 8300000, UnitPrice: "0.52"}},
			ReferenceUnitPrice: "0.05",
		},
	}}
	for _, tc := range []struct{ pixels, refs, micros int64 }{
		{2610000, 0, 130000},
		{2610000, 1, 180000},
		{2610001, 2, 330000},
		{4630000, 0, 230000},
		{4630001, 10, 1020000},
	} {
		cost, err := price.Cost(domain.Usage{ImagePixels: [32]int64{tc.pixels}, ReferenceImages: tc.refs})
		require.NoError(t, err)
		require.Equal(t, tc.micros, cost)
	}
	bound, err := price.ImageUpperCost(10, 1, false)
	require.NoError(t, err)
	require.EqualValues(t, 1020000, bound)
}

func TestImageTariffCountsClassifiedUsageOrProviderAmount(t *testing.T) {
	p := domain.Price{Currency: "USD", FX: "7.25", Multiplier: "1.2", Discount: "0.9",
		MediaTariff: &domain.MediaTariff{Meter: domain.ImageTokens, UnitSize: 1000000, UnitPrice: "5", OutputTokenPrice: "30"}}
	cost, err := p.Cost(domain.Usage{Input: 100, Output: 2000})
	require.NoError(t, err)
	require.EqualValues(t, 473715, cost)
	_, err = p.Cost(domain.Usage{Input: 100})
	require.ErrorIs(t, err, domain.ErrUnknown)
	p.MediaTariff = &domain.MediaTariff{Meter: domain.ReportedImageAmount, Adapter: "openrouter"}
	cost, err = p.Cost(domain.Usage{ProviderAmount: "0.0605"})
	require.NoError(t, err)
	require.EqualValues(t, 473715, cost)
	_, err = p.Cost(domain.Usage{ProviderAmount: "0"})
	require.ErrorIs(t, err, domain.ErrUnknown)
}

func TestVideoSecondsTariffUsesFractionalVideoDuration(t *testing.T) {
	p := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1",
		MediaTariff: &domain.MediaTariff{Meter: domain.OutputVideoSeconds, Adapter: "volcengine_motion", UnitPrice: "0.4", UnitSize: 1, MaxQuantity: 31}}
	cost, err := p.Cost(domain.Usage{VideoDurationMS: 6125})
	require.NoError(t, err)
	require.EqualValues(t, 2450000, cost)
	credits, err := domain.Credits(cost)
	require.NoError(t, err)
	require.EqualValues(t, 25, credits)
	cost, err = p.Cost(domain.Usage{VideoDurationMS: 31001})
	require.NoError(t, err)
	require.EqualValues(t, 12400400, cost)
	_, err = p.Cost(domain.Usage{})
	require.ErrorIs(t, err, domain.ErrUnknown)
}

func TestImagePurchaseAndSaleAcrossProviders(t *testing.T) {
	for _, tc := range []struct {
		name   string
		tariff domain.MediaTariff
		usage  domain.Usage
	}{
		{"openai", domain.MediaTariff{Meter: domain.ImageTokens, UnitSize: 1000000, UnitPrice: "5", OutputTokenPrice: "30"}, domain.Usage{Input: 100, Output: 2000}},
		{"openrouter", domain.MediaTariff{Meter: domain.ReportedImageAmount, Adapter: "openrouter"}, domain.Usage{ProviderAmount: "0.0605"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			purchase := domain.Price{Currency: "USD", FX: "7.25", Multiplier: "1", Discount: "1", MediaTariff: &tc.tariff}
			sale := purchase
			sale.Multiplier, sale.Discount = "1.2", "0.9"
			cost, err := purchase.Cost(tc.usage)
			require.NoError(t, err)
			require.EqualValues(t, 438625, cost)
			amount, err := sale.Cost(tc.usage)
			require.NoError(t, err)
			require.EqualValues(t, 473715, amount)
			credits, err := domain.Credits(amount)
			require.NoError(t, err)
			require.EqualValues(t, 5, credits)
			_, err = purchase.Cost(domain.Usage{})
			require.ErrorIs(t, err, domain.ErrUnknown)
		})
	}
}
