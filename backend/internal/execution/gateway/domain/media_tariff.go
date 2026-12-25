package domain

import (
	"math/big"
	"slices"
	"strconv"
	"strings"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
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

// ImagePixelTier defines the charge for a configured image output size.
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
		units, err := m.imageUnits(u)
		if err != nil {
			return nil, err
		}
		total := new(big.Rat)
		for _, item := range units {
			rate, _ := new(big.Rat).SetString(item.rate)
			total.Add(total, rate.Mul(rate, big.NewRat(item.quantity*1000000, 1)))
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

// MaxMediaOutputs returns the model limit for output count.
func (m Model) MaxMediaOutputs() int {
	if t := m.Price.MediaTariff; t != nil && t.Image != nil {
		return max(1, t.Image.GroupMax)
	}
	return 1
}

// ImageLayerCount estimates the number of billable layers for the image request.
func (in MediaInput) ImageLayerCount(tariff ImagePixelTariff) int {
	if in.Mode != "image_layers" {
		return in.OutputCount
	}
	if count, ok := in.Params["max_layers"].(float64); ok {
		return int(count)
	}
	return tariff.LayerMax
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

type imageUnit struct {
	rate     string
	quantity int64
}

// EstimatedImagePixels returns the requested geometry. Final usage is always
// derived from the supplier's outputs independent of this estimate.
func (in MediaInput) EstimatedImagePixels() (int64, bool) {
	key := "size"
	if in.Mode == "image_layers" {
		key = "layer_size"
	}
	size, _ := in.Params[key].(string)
	return catalog.ImagePixels(size)
}

func imageTier(tiers []ImagePixelTier, pixels int64) (ImagePixelTier, error) {
	index := slices.IndexFunc(tiers, func(t ImagePixelTier) bool { return t.MaxPixels == 0 || pixels <= t.MaxPixels })
	if index < 0 || pixels <= 0 {
		return ImagePixelTier{}, ErrUnknown
	}
	return tiers[index], nil
}

// ImageUnitCNY uses the same pixel band and commercial terms as settlement.
func (p Price) ImageUnitCNY(pixels int64, layers bool) (string, error) {
	if p.MediaTariff == nil || p.MediaTariff.Image == nil {
		return "", ErrInvalid
	}
	tiers, _ := p.MediaTariff.Image.tiers(layers)
	tier, err := imageTier(tiers, pixels)
	if err != nil {
		return "", err
	}
	return p.UnitCNY(tier.UnitPrice)
}

// PublishesMediaMetric limits the displayed price list to the approved modes.
// The tariff itself must still be complete, including inactive bands.
func (m Model) PublishesMediaMetric(metric string) bool {
	if m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ArkAudioDuration {
		return slices.Contains([]string{"audio.generation", "audio.video_dubbing", "audio.translation", "audio.separation"}, metric)
	}
	if m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ImageTokens {
		return metric == "input" || metric == "output"
	}
	has := func(mode string) bool { return slices.Contains(m.Modes, mode) }
	if m.VideoMetering != nil {
		switch {
		case strings.HasPrefix(metric, "video.output."):
			return has("text2video") || has("image2video") || has("omni_reference")
		case strings.HasPrefix(metric, "video.reference."):
			return has("omni_reference") || has("video_edit") || has("video_extend")
		}
	}
	if m.Price.MediaTariff == nil || m.Price.MediaTariff.Image == nil {
		return false
	}
	splitLayers := len(m.Price.MediaTariff.Image.LayerTiers) > 0
	switch {
	case metric == "image.reference":
		return has("image2image") || has("image_layers")
	case strings.HasPrefix(metric, "image.layer."):
		return has("image_layers") && splitLayers
	case strings.HasPrefix(metric, "image.output."):
		return has("text2image") || has("image2image") || has("image_layers") && !splitLayers
	}
	return false
}

// Both charge calculation and disjoint meter facts use the very same tier
// selection. Only successful outputs occur in the compact pixel array.
func (m MediaTariff) imageUnits(u Usage) (map[string]imageUnit, error) {
	if m.Image == nil || u.ReferenceImages < 0 || u.ReferenceImages > m.MaxQuantity || u.ImagePixels[0] == 0 {
		return nil, ErrUnknown
	}
	units := map[string]imageUnit{"image.reference": {rate: m.Image.ReferenceUnitPrice, quantity: max(0, u.ReferenceImages-m.Image.FreeReferenceImages)}}
	tiers, limit := m.Image.tiers(u.ImageLayers)
	name := "image.output."
	if u.ImageLayers && len(m.Image.LayerTiers) > 0 {
		name = "image.layer."
	}
	for i, pixels := range u.ImagePixels {
		if pixels == 0 {
			continue
		}
		if i >= limit || pixels < 0 || pixels > 1<<30 || i > 0 && u.ImagePixels[i-1] == 0 {
			return nil, ErrUnknown
		}
		tier, err := imageTier(tiers, pixels)
		if err != nil {
			return nil, err
		}
		metric := name + strconv.FormatInt(tier.MaxPixels, 10)
		units[metric] = imageUnit{rate: tier.UnitPrice, quantity: units[metric].quantity + 1}
	}
	return units, nil
}

// MediaUnits binds the charge buckets to the request's original references and
// resolution. Counters from a different modality cannot supplement this bill.
func (m Model) MediaUnits(in MediaInput, u Usage) (map[string]int64, error) {
	if m.Release == nil || m.Protocol != "media" || in.Model != m.Name || !slices.Contains(m.Modes, in.Mode) || u.Validate() != nil {
		return nil, ErrUnknown
	}
	if m.VideoMetering != nil {
		if !u.IsVideoUsage() || in.VideoUsage(u.Output) != u {
			return nil, ErrUnknown
		}
		if _, err := m.Price.VideoUnitPrice(u); err != nil {
			return nil, err
		}
		metric := "video.output."
		if u.VideoReference {
			metric = "video.reference."
		}
		return map[string]int64{metric + u.VideoResolution: u.Output}, nil
	}
	tariff := m.Price.MediaTariff
	if tariff != nil && tariff.Meter == ImageTokens {
		if in.Mode != "text2image" || in.OutputCount != 1 || len(in.References) > 0 || u.Input <= 0 || u.Output <= 0 || u != (Usage{Input: u.Input, Output: u.Output}) {
			return nil, ErrUnknown
		}
		return map[string]int64{"input": u.Input, "output": u.Output}, nil
	}
	if tariff == nil || tariff.Image == nil {
		return nil, ErrUnknown
	}
	expected := Usage{ImageLayers: in.Mode == "image_layers", ReferenceImages: int64(len(in.References)), ImagePixels: u.ImagePixels}
	if u != expected {
		return nil, ErrUnknown
	}
	units, err := tariff.imageUnits(u)
	if err != nil {
		return nil, err
	}
	out := make(map[string]int64, len(units))
	var count int64
	for metric, item := range units {
		out[metric] = item.quantity
		if metric != "image.reference" {
			count += item.quantity
		}
	}
	if count < 1 || count > int64(in.ImageLayerCount(*tariff.Image)) {
		return nil, ErrUnknown
	}
	return out, nil
}

// RequiresDelivery keeps the original charge policy on legacy image contracts.
// Reviewed images and metered videos must be verifiably archived before debit.
func (m Model) RequiresDelivery() bool {
	return m.UsesVideoDeliveryMeter() || m.Release != nil && m.Release.Driver == ArkImagePixels
}
