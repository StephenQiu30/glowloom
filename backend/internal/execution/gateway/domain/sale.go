package domain

import (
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
		a.HighPrice, b.HighPrice = "", ""
		a.ExtraReferencePrice, b.ExtraReferencePrice = "", ""
		return reflect.DeepEqual(a, b)
	}
	return true
}
