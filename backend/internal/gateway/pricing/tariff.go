// Package pricing implements Glowloom's exact rational (math/big.Rat) dynamic
// pricing and credit quotation engine. All Quote, Hold, and Settle operations
// share this single source of truth so displayed credits match actual charges.
package pricing

import (
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// DefaultMicrosPerCredit fixes the ledger benchmark: 1 credit = 0.1 CNY = 100,000 micros.
const DefaultMicrosPerCredit int64 = 100_000

// DefaultBillingConfig returns the standard platform defaults:
// 1 credit = 0.1 CNY (1:10), 1 USD = 8.00 CNY, default sale multiplier = 1.1.
func DefaultBillingConfig() model.BillingConfig {
	return model.BillingConfig{
		MicrosPerCredit:       DefaultMicrosPerCredit,
		USDToCNYRate:          "8.000000",
		DefaultSaleMultiplier: "1.1000",
	}
}

// UsageInput describes either pre-flight quote parameters or post-call actual usage.
type UsageInput struct {
	// Token metering
	InputTokens       int64
	CachedInputTokens int64
	CacheWriteTokens  int64
	OutputTokens      int64

	// Media / request metering
	Count          int64  // image count or request count (defaults to 1 when <= 0 for non-token)
	Seconds        int64  // video/audio duration seconds
	OptionKey      string // e.g. "1080p", "1024x1024", "hd"
	ReferenceCount int64  // reference image count

	// Passthrough upstream cost (e.g. OpenRouter returned USD cost)
	UpstreamCost     string
	UpstreamCurrency string // "USD" | "CNY"
}

// EvalResult is the exact monetary and credit result produced by Evaluate.
type EvalResult struct {
	SaleMicros          int64  `json:"sale_micros"`
	Credits             int64  `json:"credits"`
	EffectiveFX         string `json:"effective_fx"`
	EffectiveMultiplier string `json:"effective_multiplier"`
	DisplayUnitSummary  string `json:"display_unit_summary"`
	Deterministic       bool   `json:"deterministic"`
}

var (
	errInvalidTariff = errors.New("invalid gateway tariff specification")
	errInvalidConfig = errors.New("invalid gateway billing config")
	oneMillion       = big.NewInt(1_000_000)
)

func parsePositiveRat(raw string) (*big.Rat, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, errInvalidTariff
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() <= 0 {
		return nil, errInvalidTariff
	}
	return r, nil
}

func parseNonNegativeRat(raw string) (*big.Rat, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return new(big.Rat), nil
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() < 0 {
		return nil, errInvalidTariff
	}
	return r, nil
}

func ceilRatToInt64(r *big.Rat) int64 {
	if r == nil || r.Sign() <= 0 {
		return 0
	}
	num := new(big.Int).Set(r.Num())
	den := new(big.Int).Set(r.Denom())
	q, rem := new(big.Int).QuoRem(num, den, new(big.Int))
	if rem.Sign() > 0 {
		q.Add(q, big.NewInt(1))
	}
	return q.Int64()
}

func formatRatDecimal(r *big.Rat, decimals int) string {
	if r == nil {
		return "0"
	}
	s := r.FloatString(decimals)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(s, "0")
		s = strings.TrimRight(s, ".")
	}
	if s == "" || s == "-0" {
		return "0"
	}
	return s
}

func resolveFX(currency string, useGlobal bool, customFX string, cfg model.BillingConfig) (*big.Rat, error) {
	cur := strings.ToUpper(strings.TrimSpace(currency))
	if cur == "" || cur == "CNY" {
		return big.NewRat(1, 1), nil
	}
	if cur != "USD" {
		return nil, fmt.Errorf("%w: unsupported currency %q", errInvalidTariff, currency)
	}
	if !useGlobal && strings.TrimSpace(customFX) != "" {
		return parsePositiveRat(customFX)
	}
	fx, err := parsePositiveRat(cfg.USDToCNYRate)
	if err != nil {
		return nil, fmt.Errorf("%w: usd_to_cny_rate", errInvalidConfig)
	}
	return fx, nil
}

func resolveMultiplier(override string, cfg model.BillingConfig) (*big.Rat, error) {
	if strings.TrimSpace(override) != "" {
		return parsePositiveRat(override)
	}
	m, err := parsePositiveRat(cfg.DefaultSaleMultiplier)
	if err != nil {
		return nil, fmt.Errorf("%w: default_sale_multiplier", errInvalidConfig)
	}
	return m, nil
}

// MicrosToCredits converts CNY micros to integer credits using ceiling rounding
// with 1 credit = 0.1 CNY (100,000 micros).
func MicrosToCredits(saleMicros int64, microsPerCredit int64) int64 {
	if saleMicros <= 0 {
		return 0
	}
	if microsPerCredit <= 0 {
		microsPerCredit = DefaultMicrosPerCredit
	}
	return (saleMicros + microsPerCredit - 1) / microsPerCredit
}

// IsPricingReady reports whether the logical model has enough pricing data to be activated.
func IsPricingReady(mode model.PricingMode, tariff *model.TariffSpec) bool {
	switch mode {
	case model.PricingFree, model.PricingPassthrough:
		return true
	case model.PricingCatalogDefault, model.PricingCustom:
		if tariff == nil {
			return false
		}
		switch tariff.Kind {
		case model.TariffToken:
			in, err1 := parseNonNegativeRat(tariff.InputPerMillion)
			out, err2 := parseNonNegativeRat(tariff.OutputPerMillion)
			return err1 == nil && err2 == nil && (in.Sign() > 0 || out.Sign() > 0)
		case model.TariffPerImage, model.TariffPerSecond, model.TariffPerRequest:
			if base, err := parseNonNegativeRat(tariff.BaseUnitPrice); err == nil && base.Sign() > 0 {
				return true
			}
			for _, v := range tariff.OptionPrices {
				if r, err := parseNonNegativeRat(v); err == nil && r.Sign() > 0 {
					return true
				}
			}
			return false
		default:
			return false
		}
	default:
		return false
	}
}

// Evaluate computes exact sale micros and integer credits for a pricing mode,
// tariff specification, global billing config, and usage/quote input.
func Evaluate(mode model.PricingMode, tariff *model.TariffSpec, cfg model.BillingConfig, in UsageInput) (EvalResult, error) {
	microsPerCredit := cfg.MicrosPerCredit
	if microsPerCredit <= 0 {
		microsPerCredit = DefaultMicrosPerCredit
	}

	if mode == model.PricingFree {
		return EvalResult{
			SaleMicros:          0,
			Credits:             0,
			EffectiveFX:         "1",
			EffectiveMultiplier: "0",
			DisplayUnitSummary:  "免费",
			Deterministic:       true,
		}, nil
	}

	multOverride := ""
	if tariff != nil {
		multOverride = tariff.Multiplier
	}
	mult, err := resolveMultiplier(multOverride, cfg)
	if err != nil {
		return EvalResult{}, err
	}

	if mode == model.PricingPassthrough {
		cur := in.UpstreamCurrency
		if cur == "" && tariff != nil {
			cur = tariff.Currency
		}
		if cur == "" {
			cur = "USD"
		}
		useGlobal := true
		customFX := ""
		if tariff != nil {
			useGlobal = tariff.UseGlobalFX
			customFX = tariff.CustomFX
		}
		fx, err := resolveFX(cur, useGlobal, customFX, cfg)
		if err != nil {
			return EvalResult{}, err
		}
		cost, err := parseNonNegativeRat(in.UpstreamCost)
		if err != nil {
			return EvalResult{}, err
		}
		// saleMicros = ceil(cost * fx * mult * 1_000_000)
		microsRat := new(big.Rat).Mul(cost, fx)
		microsRat.Mul(microsRat, mult)
		microsRat.Mul(microsRat, new(big.Rat).SetInt(oneMillion))
		saleMicros := ceilRatToInt64(microsRat)
		return EvalResult{
			SaleMicros:          saleMicros,
			Credits:             MicrosToCredits(saleMicros, microsPerCredit),
			EffectiveFX:         formatRatDecimal(fx, 4),
			EffectiveMultiplier: formatRatDecimal(mult, 4),
			DisplayUnitSummary:  FormatPriceSummary(mode, tariff),
			Deterministic:       false,
		}, nil
	}

	if tariff == nil {
		return EvalResult{}, errInvalidTariff
	}
	fx, err := resolveFX(tariff.Currency, tariff.UseGlobalFX, tariff.CustomFX, cfg)
	if err != nil {
		return EvalResult{}, err
	}

	rawBase := new(big.Rat)
	deterministic := true

	switch tariff.Kind {
	case model.TariffToken:
		deterministic = false
		inRate, cachedRate, writeRate, outRate, err := resolveTokenRates(tariff, in.InputTokens+in.CachedInputTokens+in.CacheWriteTokens)
		if err != nil {
			return EvalResult{}, err
		}
		addTokenCost(rawBase, in.InputTokens, inRate)
		addTokenCost(rawBase, in.CachedInputTokens, cachedRate)
		addTokenCost(rawBase, in.CacheWriteTokens, writeRate)
		addTokenCost(rawBase, in.OutputTokens, outRate)

	case model.TariffPerImage:
		count := in.Count
		if count <= 0 {
			count = 1
		}
		unit, err := resolveOptionUnitPrice(tariff, in.OptionKey)
		if err != nil {
			return EvalResult{}, err
		}
		rawBase.Mul(unit, big.NewRat(count, 1))
		billableRefs := in.ReferenceCount - int64(tariff.FreeRefImages)
		if billableRefs > 0 && strings.TrimSpace(tariff.RefImageUnitPrice) != "" {
			refUnit, err := parseNonNegativeRat(tariff.RefImageUnitPrice)
			if err != nil {
				return EvalResult{}, err
			}
			rawBase.Add(rawBase, new(big.Rat).Mul(refUnit, big.NewRat(billableRefs, 1)))
		}

	case model.TariffPerSecond:
		secs := in.Seconds
		if secs <= 0 {
			secs = 1
		}
		count := in.Count
		if count <= 0 {
			count = 1
		}
		unit, err := resolveOptionUnitPrice(tariff, in.OptionKey)
		if err != nil {
			return EvalResult{}, err
		}
		rawBase.Mul(unit, big.NewRat(secs*count, 1))

	case model.TariffPerRequest:
		count := in.Count
		if count <= 0 {
			count = 1
		}
		unit, err := resolveOptionUnitPrice(tariff, in.OptionKey)
		if err != nil {
			return EvalResult{}, err
		}
		rawBase.Mul(unit, big.NewRat(count, 1))

	default:
		return EvalResult{}, fmt.Errorf("%w: unknown kind %q", errInvalidTariff, tariff.Kind)
	}

	microsRat := new(big.Rat).Mul(rawBase, fx)
	microsRat.Mul(microsRat, mult)
	microsRat.Mul(microsRat, new(big.Rat).SetInt(oneMillion))
	saleMicros := ceilRatToInt64(microsRat)

	return EvalResult{
		SaleMicros:          saleMicros,
		Credits:             MicrosToCredits(saleMicros, microsPerCredit),
		EffectiveFX:         formatRatDecimal(fx, 4),
		EffectiveMultiplier: formatRatDecimal(mult, 4),
		DisplayUnitSummary:  FormatPriceSummary(mode, tariff),
		Deterministic:       deterministic,
	}, nil
}

func resolveTokenRates(t *model.TariffSpec, totalInputTokens int64) (inRate, cachedRate, writeRate, outRate *big.Rat, err error) {
	inStr := t.InputPerMillion
	cachedStr := t.CachedInputPerMillion
	writeStr := t.CacheWritePerMillion
	outStr := t.OutputPerMillion

	if len(t.Tiers) > 0 {
		tiers := append([]model.TokenTierSpec(nil), t.Tiers...)
		sort.Slice(tiers, func(i, j int) bool {
			return tiers[i].InputTokensAbove < tiers[j].InputTokensAbove
		})
		for _, tier := range tiers {
			if totalInputTokens > tier.InputTokensAbove {
				if strings.TrimSpace(tier.InputPerMillion) != "" {
					inStr = tier.InputPerMillion
				}
				if strings.TrimSpace(tier.CachedInputPerMillion) != "" {
					cachedStr = tier.CachedInputPerMillion
				}
				if strings.TrimSpace(tier.CacheWritePerMillion) != "" {
					writeStr = tier.CacheWritePerMillion
				}
				if strings.TrimSpace(tier.OutputPerMillion) != "" {
					outStr = tier.OutputPerMillion
				}
			}
		}
	}

	if inRate, err = parseNonNegativeRat(inStr); err != nil {
		return nil, nil, nil, nil, err
	}
	if cachedRate, err = parseNonNegativeRat(cachedStr); err != nil {
		return nil, nil, nil, nil, err
	}
	if writeRate, err = parseNonNegativeRat(writeStr); err != nil {
		return nil, nil, nil, nil, err
	}
	if outRate, err = parseNonNegativeRat(outStr); err != nil {
		return nil, nil, nil, nil, err
	}
	return inRate, cachedRate, writeRate, outRate, nil
}

func addTokenCost(acc *big.Rat, tokens int64, ratePerMillion *big.Rat) {
	if tokens <= 0 || ratePerMillion == nil || ratePerMillion.Sign() <= 0 {
		return
	}
	term := new(big.Rat).Mul(ratePerMillion, new(big.Rat).SetFrac(big.NewInt(tokens), oneMillion))
	acc.Add(acc, term)
}

func resolveOptionUnitPrice(t *model.TariffSpec, optionKey string) (*big.Rat, error) {
	if key := strings.TrimSpace(optionKey); key != "" && len(t.OptionPrices) > 0 {
		if raw, ok := t.OptionPrices[key]; ok && strings.TrimSpace(raw) != "" {
			return parseNonNegativeRat(raw)
		}
	}
	return parseNonNegativeRat(t.BaseUnitPrice)
}

// FormatPriceSummary returns the real USD or CNY base price string (e.g. "输入 $0.1 / 输出 $0.5 (1M)")
// without pre-converting to credits; actual credit consumption is calculated uniformly at runtime by Evaluate.
func FormatPriceSummary(mode model.PricingMode, tariff *model.TariffSpec) string {
	switch mode {
	case model.PricingFree:
		return "免费"
	case model.PricingPassthrough:
		return "上游实费透传"
	}
	if !IsPricingReady(mode, tariff) {
		return "待定价"
	}
	symbol := "¥"
	if strings.EqualFold(strings.TrimSpace(tariff.Currency), "USD") {
		symbol = "$"
	}

	switch tariff.Kind {
	case model.TariffToken:
		inRate, _ := parseNonNegativeRat(tariff.InputPerMillion)
		outRate, _ := parseNonNegativeRat(tariff.OutputPerMillion)
		if outRate.Sign() == 0 {
			return fmt.Sprintf("%s%s / 1M Token", symbol, formatRatDecimal(inRate, 4))
		}
		return fmt.Sprintf("输入 %s%s / 输出 %s%s (1M)", symbol, formatRatDecimal(inRate, 4), symbol, formatRatDecimal(outRate, 4))
	case model.TariffPerImage:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		if unit.Sign() == 0 {
			for _, v := range tariff.OptionPrices {
				if r, err := parseNonNegativeRat(v); err == nil && r.Sign() > 0 {
					unit = r
					break
				}
			}
		}
		return fmt.Sprintf("%s%s / 张", symbol, formatRatDecimal(unit, 4))
	case model.TariffPerSecond:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		if unit.Sign() == 0 {
			for _, v := range tariff.OptionPrices {
				if r, err := parseNonNegativeRat(v); err == nil && r.Sign() > 0 {
					unit = r
					break
				}
			}
		}
		return fmt.Sprintf("%s%s / 秒", symbol, formatRatDecimal(unit, 4))
	case model.TariffPerRequest:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		return fmt.Sprintf("%s%s / 次", symbol, formatRatDecimal(unit, 4))
	default:
		return "待定价"
	}
}

// FormatCreditSummary returns a concise Chinese credit price string for admin tables
// and creator model selectors (anchored at 1 credit = 0.1 CNY = 10 credits/CNY).
func FormatCreditSummary(mode model.PricingMode, tariff *model.TariffSpec, cfg model.BillingConfig) string {
	switch mode {
	case model.PricingFree:
		return "免费"
	case model.PricingPassthrough:
		multOverride := ""
		if tariff != nil {
			multOverride = tariff.Multiplier
		}
		m, err := resolveMultiplier(multOverride, cfg)
		if err != nil {
			return "上游透传"
		}
		return fmt.Sprintf("上游透传 × %s", formatRatDecimal(m, 2))
	}
	if !IsPricingReady(mode, tariff) {
		return "待定价"
	}
	fx, err := resolveFX(tariff.Currency, tariff.UseGlobalFX, tariff.CustomFX, cfg)
	if err != nil {
		return "待定价"
	}
	mult, err := resolveMultiplier(tariff.Multiplier, cfg)
	if err != nil {
		return "待定价"
	}
	creditsPerCNY := big.NewRat(1_000_000, DefaultMicrosPerCredit) // 10 credits per CNY
	if cfg.MicrosPerCredit > 0 {
		creditsPerCNY = big.NewRat(1_000_000, cfg.MicrosPerCredit)
	}
	factor := new(big.Rat).Mul(fx, mult)
	factor.Mul(factor, creditsPerCNY)

	switch tariff.Kind {
	case model.TariffToken:
		// Display credits per 1M tokens so numbers stay clean (e.g. $1/1M * 8 * 1.1 * 10 = 88 积分/1M)
		inRate, _ := parseNonNegativeRat(tariff.InputPerMillion)
		outRate, _ := parseNonNegativeRat(tariff.OutputPerMillion)
		inCredits := new(big.Rat).Mul(inRate, factor)
		outCredits := new(big.Rat).Mul(outRate, factor)
		if outCredits.Sign() == 0 {
			return fmt.Sprintf("%s 积分 / 1M Token", formatRatDecimal(inCredits, 2))
		}
		return fmt.Sprintf("输入 %s / 输出 %s 积分 (1M)", formatRatDecimal(inCredits, 2), formatRatDecimal(outCredits, 2))
	case model.TariffPerImage:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		if unit.Sign() == 0 {
			for _, v := range tariff.OptionPrices {
				if r, err := parseNonNegativeRat(v); err == nil && r.Sign() > 0 {
					unit = r
					break
				}
			}
		}
		credits := new(big.Rat).Mul(unit, factor)
		return fmt.Sprintf("%s 积分 / 张", formatRatDecimal(credits, 2))
	case model.TariffPerSecond:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		if unit.Sign() == 0 {
			for _, v := range tariff.OptionPrices {
				if r, err := parseNonNegativeRat(v); err == nil && r.Sign() > 0 {
					unit = r
					break
				}
			}
		}
		credits := new(big.Rat).Mul(unit, factor)
		return fmt.Sprintf("%s 积分 / 秒", formatRatDecimal(credits, 2))
	case model.TariffPerRequest:
		unit, _ := resolveOptionUnitPrice(tariff, "")
		credits := new(big.Rat).Mul(unit, factor)
		return fmt.Sprintf("%s 积分 / 次", formatRatDecimal(credits, 2))
	default:
		return "待定价"
	}
}
