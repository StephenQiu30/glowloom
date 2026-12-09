package domain

import (
	"math/big"
	"slices"
	"strconv"
	"strings"
)

const (
	// SpeechCharacters meters the count reported by a successful TTS terminal frame.
	SpeechCharacters = "speech_characters_v1"
	// OriginalAudioSeconds meters the provider's original duration before playback speed changes.
	OriginalAudioSeconds = "original_audio_seconds_v1"
	// ArkImagePixels meters each delivered image and the billable input images.
	ArkImagePixels = "ark_image_pixels_v1"
	// ImageTokens bills the Images API text input and image output token buckets.
	ImageTokens = "image_tokens_v1"
	// ReportedImageAmount uses the official gateway's actual USD charge.
	ReportedImageAmount = "reported_image_amount_v1"
	// OutputVideoSeconds bills the duration of the verified output video track.
	OutputVideoSeconds = "output_video_seconds_v1"
)

// MediaTariff stores a price per official billing unit and an explicit quantity ceiling.
type MediaTariff struct {
	Meter            string            `json:"meter"`
	UnitPrice        string            `json:"unit_price"`
	UnitSize         int64             `json:"unit_size"`
	MaxQuantity      int64             `json:"max_quantity"`
	Image            *ImagePixelTariff `json:"image,omitempty"`
	ArkAudio         *ArkAudioTariff   `json:"ark_audio,omitempty"`
	SourceURL        string            `json:"source_url,omitempty"`
	Observed         string            `json:"observed_on,omitempty"`
	Adapter          string            `json:"adapter,omitempty"`
	OutputTokenPrice string            `json:"output_token_price,omitempty"`
}

// ImagePixelTariff prices delivered pixels and counts only billable references.
type ImagePixelTariff struct {
	Tiers               []ImagePixelTier `json:"tiers" binding:"required"`
	LayerTiers          []ImagePixelTier `json:"layer_tiers,omitempty"`
	GroupMax            int              `json:"group_max,omitempty"`
	LayerMax            int              `json:"layer_max,omitempty"`
	FreeReferenceImages int64            `json:"free_reference_images"`
	ReferenceUnitPrice  string           `json:"reference_unit_price" binding:"required"`
}

type ImagePixelTier struct {
	// Zero marks a final tier without a supplier-defined upper boundary.
	MaxPixels int64  `json:"max_pixels"`
	UnitPrice string `json:"unit_price" binding:"required"`
}

func (p ImagePixelTariff) valid(maxReferences int64) bool {
	if len(p.Tiers) == 0 || len(p.Tiers) > 16 || p.FreeReferenceImages < 0 ||
		p.FreeReferenceImages > maxReferences || !decimalRate.MatchString(p.ReferenceUnitPrice) {
		return false
	}
	return validImageTiers(p.Tiers) && p.GroupMax >= 0 && p.GroupMax <= 15 && p.LayerMax >= 0 && p.LayerMax <= 32 &&
		(len(p.LayerTiers) == 0 || p.LayerMax > 0 && validImageTiers(p.LayerTiers))
}

func validImageTiers(tiers []ImagePixelTier) bool {
	var previous int64
	for i, tier := range tiers {
		unbounded := tier.MaxPixels == 0 && i == len(tiers)-1
		if !positiveRate(tier.UnitPrice) || (!unbounded && (tier.MaxPixels <= previous || tier.MaxPixels > 1<<30)) {
			return false
		}
		previous = tier.MaxPixels
	}
	return true
}

func (m MediaTariff) valid() bool {
	if (m.Meter == ArkAudioDuration) != (m.ArkAudio != nil) {
		return false
	}
	if m.ArkAudio != nil {
		if m.Image != nil || m.UnitSize != 0 || m.UnitPrice != "" || m.MaxQuantity != 0 || m.OutputTokenPrice != "" || m.Adapter != "" {
			return false
		}
		for _, rate := range m.ArkAudio.rates() {
			if !positiveRate(rate) {
				return false
			}
		}
		return true
	}
	if m.Meter == ArkImagePixels {
		return m.Image != nil && m.UnitPrice == "" && m.UnitSize == 0 && m.OutputTokenPrice == "" &&
			m.Adapter == "" && m.MaxQuantity > 0 && m.MaxQuantity <= 16 && m.Image.valid(m.MaxQuantity)
	}
	if m.Image != nil {
		return false
	}
	if m.Meter == ReportedImageAmount {
		return m.MatchesAdapter(m.Adapter) && m.UnitPrice == "" && m.UnitSize == 0 &&
			(m.Adapter == "openrouter" && m.MaxQuantity >= 0 && m.MaxQuantity <= 16 ||
				m.Adapter == "vercel" && m.MaxQuantity == 0) &&
			m.OutputTokenPrice == ""
	}
	if m.Meter == ImageTokens {
		return m.UnitSize == 1000000 && m.MaxQuantity == 0 && positiveRate(m.UnitPrice) && positiveRate(m.OutputTokenPrice) &&
			m.Adapter == ""
	}
	if !decimalRate.MatchString(m.UnitPrice) || m.MaxQuantity <= 0 || m.MaxQuantity > 1<<20 ||
		m.UnitSize <= 0 || m.UnitSize > 1<<20 || m.rate().Sign() <= 0 {
		return false
	}
	if m.OutputTokenPrice != "" {
		return false
	}
	switch m.Meter {
	case OutputVideoSeconds:
		return m.MatchesAdapter(m.Adapter) && m.UnitSize == 1 && m.MaxQuantity <= 600
	case SpeechCharacters, OriginalAudioSeconds:
		return true
	default:
		return false
	}
}

func positiveRate(raw string) bool {
	if !decimalRate.MatchString(raw) {
		return false
	}
	r, _ := new(big.Rat).SetString(raw)
	return r.Sign() > 0
}

// UsesAuthorizedCeiling identifies media with no supplier token ceiling.
func (m MediaTariff) UsesAuthorizedCeiling() bool {
	return m.Meter == ReportedImageAmount || m.Meter == ImageTokens
}

func (m MediaTariff) rate() *big.Rat {
	rate, _ := new(big.Rat).SetString(m.UnitPrice)
	return rate.Mul(rate, big.NewRat(1000000, m.UnitSize))
}

func (m MediaTariff) cost(u Usage) (*big.Rat, error) {
	switch m.Meter {
	case ArkAudioDuration:
		return m.ArkAudio.cost(u.AudioMode, u.AudioDurationMS)
	case OutputVideoSeconds:
		// The quote's ceiling limits the user's debit. An overlong original
		// result still carries a measurable procurement cost.
		if u.VideoDurationMS <= 0 {
			return nil, ErrUnknown
		}
		return new(big.Rat).Mul(m.rate(), big.NewRat(u.VideoDurationMS, 1000)), nil
	case ReportedImageAmount:
		if !positiveRate(string(u.ProviderAmount)) {
			return nil, ErrUnknown
		}
		cost, _ := new(big.Rat).SetString(string(u.ProviderAmount))
		return cost.Mul(cost, big.NewRat(1000000, 1)), nil
	case ImageTokens:
		if u.Input <= 0 || u.Output <= 0 || u.CacheRead != 0 || u.CacheWrite != 0 {
			return nil, ErrUnknown
		}
		output, _ := new(big.Rat).SetString(m.OutputTokenPrice)
		input := new(big.Rat).Mul(m.rate(), big.NewRat(u.Input, 1))
		return input.Add(input, output.Mul(output, big.NewRat(u.Output, 1))), nil
	}
	if m.Meter == ArkImagePixels {
		if u.ReferenceImages < 0 || u.ReferenceImages > m.MaxQuantity || u.ImagePixels[0] == 0 {
			return nil, ErrUnknown
		}
		total := m.Image.cost("0", u.ReferenceImages)
		tiers, limit := m.Image.tiers(u.ImageLayers)
		for index, pixels := range u.ImagePixels {
			if pixels == 0 {
				continue
			}
			if index >= limit || pixels < 0 || pixels > 1<<30 {
				return nil, ErrUnknown
			}
			tier := slices.IndexFunc(tiers, func(tier ImagePixelTier) bool {
				return tier.MaxPixels == 0 || pixels <= tier.MaxPixels
			})
			if tier < 0 {
				return nil, ErrUnknown
			}
			total.Add(total, m.Image.cost(tiers[tier].UnitPrice, 0))
		}
		return total, nil
	}
	var q *big.Rat
	if m.Meter == SpeechCharacters {
		q = new(big.Rat).SetInt64(u.Characters)
	} else if decimalRate.MatchString(string(u.OriginalSeconds)) {
		q, _ = new(big.Rat).SetString(string(u.OriginalSeconds))
	}
	if q == nil || q.Sign() <= 0 || q.Cmp(big.NewRat(m.MaxQuantity, 1)) > 0 {
		return nil, ErrUnknown
	}
	return q.Mul(q, m.rate()), nil
}

func (p ImagePixelTariff) cost(unitPrice string, references int64) *big.Rat {
	price, _ := new(big.Rat).SetString(unitPrice)
	input, _ := new(big.Rat).SetString(p.ReferenceUnitPrice)
	billable := max(0, references-p.FreeReferenceImages)
	price.Add(price, input.Mul(input, big.NewRat(billable, 1)))
	return price.Mul(price, big.NewRat(1000000, 1))
}

func (m MediaTariff) upperMicros() *big.Rat {
	if m.ArkAudio != nil {
		upper := new(big.Rat)
		for mode := range m.ArkAudio.rates() {
			cost, _ := m.ArkAudio.cost(mode, m.ArkAudio.limitMS(mode))
			if cost.Cmp(upper) > 0 {
				upper = cost
			}
		}
		return upper
	}
	if m.Meter == ArkImagePixels {
		upper := m.imageUpperMicros(m.MaxQuantity, max(1, m.Image.GroupMax), false)
		if m.Image.LayerMax > 0 {
			layers := m.imageUpperMicros(1, m.Image.LayerMax, true)
			if layers.Cmp(upper) > 0 {
				return layers
			}
		}
		return upper
	}
	return new(big.Rat).Mul(m.rate(), big.NewRat(m.MaxQuantity, 1))
}

func (p ImagePixelTariff) tiers(layers bool) ([]ImagePixelTier, int) {
	if layers {
		if len(p.LayerTiers) != 0 {
			return p.LayerTiers, p.LayerMax
		}
		return p.Tiers, p.LayerMax
	}
	return p.Tiers, max(1, p.GroupMax)
}

func (m MediaTariff) imageUpperMicros(refs int64, count int, layers bool) *big.Rat {
	upper := new(big.Rat)
	tiers, _ := m.Image.tiers(layers)
	for _, tier := range tiers {
		if cost := m.Image.cost(tier.UnitPrice, 0); cost.Cmp(upper) > 0 {
			upper = cost
		}
	}
	return upper.Mul(upper, big.NewRat(int64(count), 1)).Add(upper, m.Image.cost("0", refs))
}

// ImageUpperCost bounds a single delivery for the already verified reference count.
func (p Price) ImageUpperCost(refs int64, count int, layers bool) (int64, error) {
	m := p.MediaTariff
	if m == nil || m.Meter != ArkImagePixels || p.Validate() != nil || refs < 0 || refs > m.MaxQuantity {
		return 0, ErrInvalid
	}
	_, limit := m.Image.tiers(layers)
	if count < 1 || count > limit {
		return 0, ErrInvalid
	}
	return p.convert(m.imageUpperMicros(refs, count, layers))
}

func (m Model) MaxMediaOutputs() int {
	if t := m.Price.MediaTariff; t != nil && t.Image != nil {
		return max(1, t.Image.GroupMax)
	}
	return 1
}

func (in MediaInput) ImageLayerCount(tariff ImagePixelTariff) int {
	if in.Mode != "image_layers" {
		return in.OutputCount
	}
	if count, ok := in.Params["max_layers"].(float64); ok {
		return int(count)
	}
	return tariff.LayerMax
}

// ImagePixels resolves the explicit output size used by the image tariff.
func ImagePixels(size string) (int64, bool) {
	switch size {
	case "1K":
		return 1024 * 1024, true
	case "1.5K":
		return 1536 * 1536, true
	case "2K":
		return 2048 * 2048, true
	case "3K":
		return 3072 * 3072, true
	case "4K":
		return 4096 * 4096, true
	}
	w, h, ok := strings.Cut(strings.ToLower(size), "x")
	width, we := strconv.ParseInt(w, 10, 64)
	height, he := strconv.ParseInt(h, 10, 64)
	return width * height, ok && we == nil && he == nil && width > 0 && width <= 32768 && height > 0 && height <= 32768
}

// EstimateFromSupplierMicros applies the published sale conversion to a quoted
// supplier cost in the price contract's currency.
func (p Price) EstimateFromSupplierMicros(micros int64) (int64, error) {
	if p.Validate() != nil || micros <= 0 {
		return 0, ErrInvalid
	}
	return p.convert(big.NewRat(micros, 1))
}

func (m MediaTariff) accepts(model Model) bool {
	if m.ArkAudio != nil {
		return model.Capability == "audio.generate" && !slices.ContainsFunc(model.Modes, func(mode string) bool {
			return m.ArkAudio.rates()[mode] == ""
		})
	}
	if m.UsesAuthorizedCeiling() {
		if model.Capability != "image.generate" || model.PurchaseCap <= 0 || len(model.Modes) == 0 {
			return false
		}
		return !slices.ContainsFunc(model.Modes, func(mode string) bool {
			return mode != "text2image" && (m.Adapter != "openrouter" || mode != "image2image")
		})
	}
	if m.Meter == OutputVideoSeconds {
		return model.Capability == "video.generate" && model.OutputPolicy == "provider_success_v1" && len(model.Modes) == 1 &&
			(m.Adapter == "volcengine_avatar" && model.Modes[0] == "avatar" ||
				m.Adapter == "volcengine_motion" && model.Modes[0] == "motion")
	}
	if m.Meter == ArkImagePixels {
		return model.Capability == "image.generate" && len(model.Modes) > 0 &&
			!slices.ContainsFunc(model.Modes, func(mode string) bool {
				return mode != "text2image" && mode != "image2image" && (mode != "image_layers" || m.Image.LayerMax == 0)
			})
	}
	if model.Capability != "audio.generate" || len(model.Modes) != 1 {
		return false
	}
	return m.Meter == SpeechCharacters && model.Modes[0] == "text2audio" ||
		m.Meter == OriginalAudioSeconds && model.Modes[0] == "omni_audio"
}

// MatchesAdapter ties the meter to the adapter that supplies its evidence.
func (m MediaTariff) MatchesAdapter(adapter string) bool {
	switch m.Meter {
	case ImageTokens:
		return adapter == "openai"
	case ReportedImageAmount:
		return m.Adapter == adapter && (adapter == "openrouter" || adapter == "vercel")
	case OutputVideoSeconds:
		return m.Adapter == adapter && (adapter == "volcengine_avatar" || adapter == "volcengine_motion")
	case ArkImagePixels, ArkAudioDuration:
		return adapter == "volcengine_ark"
	case SpeechCharacters, OriginalAudioSeconds:
		return adapter == "volcengine_speech"
	default:
		return false
	}
}

// UsesVideoDeliveryMeter means settlement depends on the original archived video.
func (m Model) UsesVideoDeliveryMeter() bool {
	return m.VideoMetering != nil || m.UsesOutputVideoDuration()
}

// UsesOutputVideoDuration selects the media-verified duration instead of a provider token count.
func (m Model) UsesOutputVideoDuration() bool {
	return m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == OutputVideoSeconds
}

// CNYInvoiceMicros converts a reported original supplier amount without
// applying any nominal duration rate or sales multiplier.
func CNYInvoiceMicros(raw string) (int64, error) {
	if !decimalRate.MatchString(raw) {
		return 0, ErrInvalid
	}
	amount, _ := new(big.Rat).SetString(raw)
	return ceil(amount.Mul(amount, big.NewRat(1000000, 1)))
}
