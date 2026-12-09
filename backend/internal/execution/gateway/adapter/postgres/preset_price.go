package postgres

import (
	"encoding/json"
	"math"
	"math/big"
	"strings"

	"gorm.io/gorm"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// These fields come from the same effective, executable tariff projection shown to administrators.
type presetPrice struct {
	Unit         string              `json:"price_unit"`
	Key          string              `json:"key"`
	Adapter      string              `json:"adapter"`
	Upstream     string              `json:"upstream"`
	BaseURL      string              `json:"base_url"`
	Capability   string              `json:"capability"`
	Current      bool                `json:"price_current"`
	Currency     string              `json:"currency"`
	FX           string              `json:"price_fx"`
	SourceURL    string              `json:"price_source_url"`
	ObservedOn   string              `json:"price_observed_on"`
	Revision     string              `json:"price_revision"`
	FXSourceURL  string              `json:"price_fx_source_url"`
	FXObservedOn string              `json:"price_fx_observed_on"`
	Text         *domain.TextTariff  `json:"text_tariff"`
	Media        *domain.MediaTariff `json:"media_tariff"`
	Request      json.Number         `json:"request_micros"`
	Token        *struct {
		Input  json.Number `json:"input"`
		Output json.Number `json:"output"`
		Read   json.Number `json:"cache_read"`
		Write  json.Number `json:"cache_write"`
	} `json:"token_price"`
	Video *domain.ArkVideoEstimateProfile `json:"video_estimate"`
	Quick *struct {
		Resolution string `json:"resolution"`
	} `json:"quick_onboarding"`
}

func resolvePresetPrice(tx *gorm.DB, presetKey, resolution string) (domain.Price, error) {
	if presetKey == "" {
		return domain.Price{}, domain.ErrUnavailable
	}
	rows, err := modelPresetDocuments(tx, presetKey)
	if err != nil {
		return domain.Price{}, err
	}
	if len(rows) != 1 {
		return domain.Price{}, domain.ErrUnavailable
	}
	var preset presetPrice
	if err := json.Unmarshal(rows[0], &preset); err != nil {
		return domain.Price{}, err
	}
	return preset.price(resolution)
}

// JSON numbers may represent whole micro-units with trailing decimal zeroes.
func wholeMicros(number json.Number) (int64, bool) {
	r, ok := new(big.Rat).SetString(number.String())
	if !ok || !r.IsInt() || !r.Num().IsInt64() || r.Sign() < 0 {
		return 0, false
	}
	return r.Num().Int64(), true
}

func (p presetPrice) price(resolution string) (domain.Price, error) {
	spec, ok := catalog.GetAdapterSpec(p.Adapter)
	if !ok || spec.AllowedBaseURL == "" || strings.TrimSuffix(p.BaseURL, "/") != spec.AllowedBaseURL ||
		p.Key == "" || p.Upstream == "" || !p.Current || p.SourceURL == "" || p.ObservedOn == "" || (p.Currency != "CNY" && p.Currency != "USD") || p.FX == "" {
		return domain.Price{}, domain.ErrUnavailable
	}
	price := domain.Price{Currency: p.Currency, FX: p.FX, Multiplier: "1", Discount: "1"}
	unit := p.Unit
	switch {
	case resolution != "":
		if p.Video == nil || p.Quick == nil || p.Revision != "" || p.Currency != "CNY" || p.Adapter != "volcengine_ark" || !catalog.IsSeedanceTokenModel(p.Upstream) {
			return domain.Price{}, domain.ErrUnavailable
		}
		rates := p.Video.Resolutions[resolution]
		rate := rates.CNYPerMillionWithoutVideo
		if rate <= 0 || rate > math.MaxInt64/1_000_000 || rates.CNYPerMillionWithVideo <= 0 || rates.CNYPerMillionWithVideo > rate {
			return domain.Price{}, domain.ErrUnavailable
		}
		price.Output = rate * 1_000_000
		price.VideoReferenceOutput = rates.CNYPerMillionWithVideo * 1_000_000
		price.VideoRates = domain.ArkVideoPublishedRates(*p.Video)
		unit = "per_million_video_tokens"
	case p.Text != nil:
		price.TextTariff = p.Text
		unit = "per_million_text_tokens"
	case p.Media != nil:
		price.MediaTariff = p.Media
		unit = p.Media.Meter
	case p.Token != nil:
		in, inOK := wholeMicros(p.Token.Input)
		out, outOK := wholeMicros(p.Token.Output)
		read, readOK := wholeMicros(p.Token.Read)
		write, writeOK := in, inOK
		if p.Token.Write != "" {
			write, writeOK = wholeMicros(p.Token.Write)
		}
		if !inOK || !outOK || !readOK || !writeOK {
			return domain.Price{}, domain.ErrUnavailable
		}
		price.Input, price.Output, price.CacheRead, price.CacheWrite = in, out, read, write
		unit = "per_million_text_tokens"
		if p.Capability == domain.EmbeddingCapability {
			if in <= 0 || out != 0 || read != 0 || write != 0 {
				return domain.Price{}, domain.ErrUnavailable
			}
			unit = "per_million_embedding_input_tokens"
		}
	case p.Request != "":
		rate, ok := wholeMicros(p.Request)
		if !ok {
			return domain.Price{}, domain.ErrUnavailable
		}
		price.Request = rate
	default:
		return domain.Price{}, domain.ErrUnavailable
	}
	if price.Validate() != nil {
		return domain.Price{}, domain.ErrUnavailable
	}
	price.Source = &domain.PriceSource{Mode: "supplier", PresetKey: p.Key, Adapter: p.Adapter, Upstream: p.Upstream, BaseURL: p.BaseURL,
		Unit: unit, Resolution: resolution, SourceURL: p.SourceURL, ObservedOn: p.ObservedOn, Revision: p.Revision,
		FXSourceURL: p.FXSourceURL, FXObservedOn: p.FXObservedOn}
	// Include the selected tariff, conversion and source identity in the reviewed snapshot.
	price.Source.Snapshot = domain.Digest(mustJSON(price))
	return price, nil
}

func addPriceSnapshots(raw json.RawMessage) (json.RawMessage, error) {
	var p presetPrice
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	var snapshots map[string]string
	resolution := ""
	if p.Video != nil && p.Quick != nil {
		resolution = p.Quick.Resolution
		snapshots = make(map[string]string)
		for res := range p.Video.Resolutions {
			if price, err := p.price(res); err == nil {
				snapshots[res] = price.Source.Snapshot
			}
		}
	}
	price, _ := p.price(resolution)
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	fields["protocols"] = mustJSON(p.protocols())
	if price.Source != nil {
		fields["price_snapshot"] = mustJSON(price.Source.Snapshot)
		fields["default_price"] = mustJSON(price)
	}
	if len(snapshots) > 0 {
		fields["price_snapshots"] = mustJSON(snapshots)
	}
	return json.Marshal(fields)
}
