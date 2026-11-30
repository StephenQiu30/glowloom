package aigateway_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestOnboardingSaleExampleUsesFrozenRateAndIntegerCredits(t *testing.T) {
	model := domain.Model{Price: domain.Price{Request: 2_000_000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}}
	require.Equal(t, &application.SaleExample{Label: "1 次调用", Credits: 20}, application.OnboardingSaleExample(model))
	model.Price.Multiplier = "1.5"
	require.EqualValues(t, 30, application.OnboardingSaleExample(model).Credits)
	model.Price.Request = 0
	require.Nil(t, application.OnboardingSaleExample(model))
}

func TestTimedSaleExampleUsesDocumentedLocalDate(t *testing.T) {
	regular := domain.TextRates{Input: "100", CacheRead: "100", CacheWrite: "100", Output: "100"}
	discount := domain.TextRates{Input: "10", CacheRead: "10", CacheWrite: "10", Output: "10"}
	tariff := &domain.TextTariff{Schedule: "deepseek_cn_2026", Observed: "2026-11-30", Tiers: []domain.TextTier{{TextRates: regular}}, OffPeak: &discount}
	model := domain.Model{Protocol: "chat", MaxInput: 1000, MaxOutput: 1000, Price: domain.Price{TextTariff: tariff, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}}
	require.Equal(t, &application.SaleExample{Label: "未缓存输入 1000 Token、普通输出 1000 Token（北京时间 2026-11-30 10:00）", Credits: 2}, application.OnboardingSaleExample(model))
	tariff.Observed = "2026-11-29"
	require.EqualValues(t, 1, application.OnboardingSaleExample(model).Credits)
	tariff.Observed = ""
	require.Nil(t, application.OnboardingSaleExample(model))
}
