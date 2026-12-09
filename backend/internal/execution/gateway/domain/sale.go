package domain

import (
	"math/big"
	"reflect"
	"slices"
)

// PriceSource identifies the tariff frozen in a price. Older contracts omit it.
type PriceSource struct {
	Mode         string `json:"mode"`
	PresetKey    string `json:"preset_key,omitempty"`
	Adapter      string `json:"adapter,omitempty"`
	Upstream     string `json:"upstream,omitempty"`
	BaseURL      string `json:"base_url,omitempty"`
	Resolution   string `json:"resolution,omitempty"`
	Unit         string `json:"unit,omitempty"`
	Snapshot     string `json:"snapshot,omitempty"`
	SourceURL    string `json:"source_url,omitempty"`
	ObservedOn   string `json:"observed_on,omitempty"`
	Revision     string `json:"revision,omitempty"`
	FXSourceURL  string `json:"fx_source_url,omitempty"`
	FXObservedOn string `json:"fx_observed_on,omitempty"`
}

// CustomPrice marks an explicitly chosen base independently of future supplier rates.
func CustomPrice(p Price) Price {
	p.Source = &PriceSource{Mode: "custom"}
	return p
}

// SameSaleMeter checks that a rate change preserves the supported usage contract.
func (p Price) SameSaleMeter(next Price) bool {
	if p.Source != nil && next.Source != nil && p.Source.Unit != "" && next.Source.Unit != "" && p.Source.Unit != next.Source.Unit {
		return false
	}
	if p.Currency != next.Currency || (p.TextTariff == nil) != (next.TextTariff == nil) || (p.MediaTariff == nil) != (next.MediaTariff == nil) {
		return false
	}
	if p.TextTariff != nil {
		a, b := *p.TextTariff, *next.TextTariff
		if !slices.EqualFunc(a.Tiers, b.Tiers, func(a, b TextTier) bool { return a.FromInput == b.FromInput }) ||
			(a.OffPeak == nil) != (b.OffPeak == nil) {
			return false
		}
		a.Tiers, b.Tiers, a.OffPeak, b.OffPeak = nil, nil, nil, nil
		a.SourceURL, b.SourceURL, a.Observed, b.Observed = "", "", "", ""
		return reflect.DeepEqual(a, b)
	}
	if p.MediaTariff != nil {
		a, b := *p.MediaTariff, *next.MediaTariff
		a.SourceURL, b.SourceURL, a.Observed, b.Observed = "", "", "", ""
		a.UnitPrice, b.UnitPrice = "", ""
		a.OutputTokenPrice, b.OutputTokenPrice = "", ""
		return reflect.DeepEqual(a, b)
	}
	return true
}

// CoversArkProcurement checks the official metered route before authorizing a paid request.
func (m Model) CoversArkProcurement(purchase Price) bool {
	sale := m.Price
	if m.VideoMetering == nil && (sale.MediaTariff == nil || sale.MediaTariff.ArkAudio == nil && sale.MediaTariff.Image == nil) {
		return true
	}
	if purchase.Validate() != nil || sale.Validate() != nil || !sale.SameSaleMeter(purchase) {
		return false
	}
	if sale.MediaTariff != nil {
		return priceScale(sale).Cmp(priceScale(purchase)) >= 0
	}
	standard := new(big.Rat).Mul(priceScale(sale), big.NewRat(sale.Output, 1))
	standardCost := new(big.Rat).Mul(priceScale(purchase), big.NewRat(purchase.Output, 1))
	reference := new(big.Rat).Mul(priceScale(sale), big.NewRat(sale.VideoReferenceOutput, 1))
	referenceCost := new(big.Rat).Mul(priceScale(purchase), big.NewRat(purchase.VideoReferenceOutput, 1))
	if standard.Cmp(standardCost) < 0 || reference.Cmp(referenceCost) < 0 {
		return false
	}
	for resolution, cost := range purchase.VideoRates {
		rate, err := sale.videoRates(resolution)
		if err != nil || new(big.Rat).Mul(priceScale(sale), big.NewRat(rate.Output, 1)).Cmp(
			new(big.Rat).Mul(priceScale(purchase), big.NewRat(cost.Output, 1))) < 0 ||
			new(big.Rat).Mul(priceScale(sale), big.NewRat(rate.Reference, 1)).Cmp(
				new(big.Rat).Mul(priceScale(purchase), big.NewRat(cost.Reference, 1))) < 0 {
			return false
		}
	}
	return true
}

func priceScale(price Price) *big.Rat {
	scale := big.NewRat(1, 1)
	for _, part := range []string{price.FX, price.Multiplier, price.Discount} {
		value, _ := new(big.Rat).SetString(part)
		scale.Mul(scale, value)
	}
	return scale
}
