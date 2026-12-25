package domain

import (
	"time"

	"github.com/google/uuid"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

// OpenAIChatTextV1 is a text-only Standard contract with a mandatory usage receipt.
const OpenAIChatTextV1 = "openai_chat_text_v1"

// DeepSeekChatTextV1 is a non-thinking direct text contract with cache receipts.
const DeepSeekChatTextV1 = "deepseek_chat_text_v1"

// ArkDeepSeekText uses Ark cached_tokens evidence and the domestic peak calendar.
const ArkDeepSeekText = "ark_deepseek_text_v1"

// ChatLimits is the intersection of the exact model profile and chat driver.
// The same bounds drive native validation and the public model description.
type ChatLimits struct {
	TemperatureMin   float64 `json:"temperature_min"`
	TemperatureMax   float64 `json:"temperature_max"`
	TopPMin          float64 `json:"top_p_min"`
	TopPMax          float64 `json:"top_p_max"`
	MaxStopSequences int     `json:"max_stop_sequences"`
}

// ChatDriverLimits returns the supported bounds of the wire adapter. An
// individual publication may narrow them, never widen them.
func ChatDriverLimits() ChatLimits {
	return ChatLimits{TemperatureMax: 2, TopPMax: 1, MaxStopSequences: 4}
}

func (l ChatLimits) valid() bool {
	driver := ChatDriverLimits()
	return l.TemperatureMin >= driver.TemperatureMin && l.TemperatureMin <= l.TemperatureMax && l.TemperatureMax <= driver.TemperatureMax &&
		l.TopPMin >= driver.TopPMin && l.TopPMin <= l.TopPMax && l.TopPMax <= driver.TopPMax &&
		l.MaxStopSequences > 0 && l.MaxStopSequences <= driver.MaxStopSequences
}

// ModelRelease binds one approved driver, contract and both commercial versions.
// Only the chat driver consumes the token and sampling fields.
type ModelRelease struct {
	MaxSupplementCredits int64      `json:"max_supplement_credits,omitempty"`
	PiTools              bool       `json:"pi_tools,omitempty"`
	Limits               ChatLimits `json:"limits"`
	Driver               string     `json:"driver"`
	ID                   uuid.UUID  `json:"id"`
	ModeSpecID           uuid.UUID  `json:"mode_spec_id"`
	SaleVersionID        uuid.UUID  `json:"sale_version_id"`
	PurchaseVersionID    uuid.UUID  `json:"purchase_version_id"`
	ContextTokens        int64      `json:"context_tokens"`
	ResponseModel        string     `json:"response_model"`
	ValidUntil           time.Time  `json:"valid_until"`
}

// TextQuote records the conservative input bound used for reservation. It is
// never used as supplier usage or substituted for a missing receipt.
type TextQuote struct {
	InputBound      int64
	OutputLimit     int64
	EstimatedMicros int64
	UsesTools       bool `json:",omitempty"`
}

// ArkVideoTokens identifies the token meter used by released Seedance profiles.
const ArkVideoTokens = "ark_video_tokens_v1"

func (m Model) validRelease() bool {
	r := m.Release
	if r == nil || r.ID == uuid.Nil || r.ModeSpecID == uuid.Nil || r.SaleVersionID == uuid.Nil || r.PurchaseVersionID == uuid.Nil || r.PurchaseVersionID == r.SaleVersionID {
		return false
	}
	if m.Protocol == "media" {
		if r.MaxSupplementCredits < 0 || r.MaxSupplementCredits > billingdomain.MaxWholeCredits || r.PiTools || r.ContextTokens != 0 || m.PresetKey == "" || r.ValidUntil.IsZero() || r.ResponseModel == "" {
			return false
		}
		switch r.Driver {
		case ImageTokens:
			return m.Capability == "image.generate" && m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ImageTokens && len(m.Modes) == 1 && m.Modes[0] == "text2image" && m.VideoMetering == nil
		case ArkAudioDuration:
			return m.Capability == "audio.generate" && m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ArkAudioDuration && m.VideoMetering == nil && len(m.Modes) > 0
		case ArkImagePixels:
			return m.Capability == "image.generate" && m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ArkImagePixels && m.VideoMetering == nil
		case ArkVideoTokens:
			if m.Capability != "video.generate" || m.VideoMetering == nil || len(m.Price.VideoRates) == 0 {
				return false
			}
			if m.VideoMetering.ReferenceTable != nil {
				return true
			}
			// Without a reviewed floor, admit only modes with no video input.
			for _, mode := range m.Modes {
				if mode != "text2video" && mode != "image2video" {
					return false
				}
			}
			return len(m.Modes) > 0 && m.VideoMetering.MaxReferenceSeconds == 0
		}
		return false
	}
	if m.Price.TextTariff == nil {
		return false
	}
	flat := r.Driver == OpenAIChatTextV1 && m.Price.TextTariff.OffPeak == nil
	timed := (r.Driver == DeepSeekChatTextV1 || r.Driver == ArkDeepSeekText) && m.Price.TextTariff.OffPeak != nil && !r.PiTools
	return r.MaxSupplementCredits == 0 && r.ResponseModel != "" && r.Limits.valid() && (flat || timed) &&
		m.Protocol == "chat" && m.Capability == "text.generate" && !m.Tools &&
		r.ContextTokens >= m.MaxInput && r.ContextTokens >= m.MaxOutput &&
		m.VideoMetering == nil && len(m.Parameters) == 0 && len(m.Modes) == 0
}

// CheckTextUsage rejects unmetered or unsupported usage before any debit.
// Cache reads are included in the input total.
func (m Model) CheckTextUsage(u Usage, quote TextQuote) error {
	expected := Usage{Input: u.Input, CacheRead: u.CacheRead, Output: u.Output}
	if m.Price.TextTariff != nil && len(m.Price.TextTariff.Tiers) == 2 {
		expected.CacheWrite = u.CacheWrite
	}
	if m.Price.TextTariff != nil && m.Price.TextTariff.Schedule != "" {
		expected.BillingStartedAt, expected.BillingReceivedAt = u.BillingStartedAt, u.BillingReceivedAt
		if _, err := m.Price.TextTariff.offPeak(u); err != nil {
			return ErrUnknown
		}
	}
	if m.Release == nil || u.Validate() != nil || u.Input == 0 || u.Input > quote.InputBound ||
		u.Output > quote.OutputLimit || u.Input+u.Output > m.Release.ContextTokens ||
		u != expected {
		return ErrUnknown
	}
	return nil
}

// TextMetrics binds disjoint quantities to the same band selected for the debit.
func (p Price) TextMetrics(u Usage) (map[string]int64, error) {
	if p.TextTariff == nil || u.Validate() != nil {
		return nil, ErrUnknown
	}
	prefix := ""
	if p.TextTariff.Schedule != "" {
		off, err := p.TextTariff.offPeak(u)
		if err != nil {
			return nil, err
		}
		if off {
			prefix = "off_peak."
		}
	}
	q := u.TextUnits()
	if len(p.TextTariff.Tiers) == 2 {
		if u.Input >= p.TextTariff.Tiers[1].FromInput {
			prefix = "long."
		}
		return map[string]int64{prefix + "input": q.Input, prefix + "cached_input": q.CacheRead, prefix + "cache_write": q.CacheWrite, prefix + "output": q.Output}, nil
	}
	return map[string]int64{prefix + "input": q.Input, prefix + "cached_input": q.CacheRead, prefix + "output": q.Output}, nil
}

// TextUnitPrices is an exact per-million CNY projection, never a billing input.
type TextUnitPrices struct {
	CacheWrite  string `json:"cache_write,omitempty"`
	LongFrom    int64  `json:"long_from,omitempty"`
	LongInput   string `json:"long_input,omitempty"`
	LongCached  string `json:"long_cached,omitempty"`
	LongWrite   string `json:"long_write,omitempty"`
	LongOutput  string `json:"long_output,omitempty"`
	Input       string `json:"input"`
	CachedInput string `json:"cached_input"`
	Output      string `json:"output"`
}

// FlatTextCNY projects a validated single-band release for catalog display.
// No rounding to micro-units or credits until real usage is aggregated.
func (p Price) FlatTextCNY() (TextUnitPrices, error) {
	if p.Validate() != nil || p.TextTariff == nil || len(p.TextTariff.Tiers) > 2 || p.TextTariff.OffPeak != nil {
		return TextUnitPrices{}, ErrInvalid
	}
	out, err := p.textUnitPrices(p.TextTariff.Tiers[0].TextRates)
	if err != nil || len(p.TextTariff.Tiers) != 2 {
		return out, err
	}
	long := p.TextTariff.Tiers[1]
	out.LongFrom = long.FromInput
	second, err := p.textUnitPrices(long.TextRates)
	if err != nil {
		return out, err
	}
	out.LongInput, out.LongCached, out.LongOutput = second.Input, second.CachedInput, second.Output
	out.CacheWrite, err = p.UnitCNY(p.TextTariff.Tiers[0].CacheWrite)
	if err != nil {
		return out, err
	}
	out.LongWrite, err = p.UnitCNY(long.CacheWrite)
	return out, err
}

// TextBandsCNY projects both reviewed windows without choosing a price by display time.
func (p Price) TextBandsCNY() (TextUnitPrices, *TextUnitPrices, error) {
	if p.TextTariff == nil || p.TextTariff.OffPeak == nil {
		flat, err := p.FlatTextCNY()
		return flat, nil, err
	}
	if p.Validate() != nil || len(p.TextTariff.Tiers) != 1 {
		return TextUnitPrices{}, nil, ErrInvalid
	}
	peak, err := p.textUnitPrices(p.TextTariff.Tiers[0].TextRates)
	if err != nil {
		return TextUnitPrices{}, nil, err
	}
	off, err := p.textUnitPrices(*p.TextTariff.OffPeak)
	return peak, &off, err
}

func (p Price) textUnitPrices(rates TextRates) (TextUnitPrices, error) {
	input, err := p.UnitCNY(rates.Input)
	if err != nil {
		return TextUnitPrices{}, err
	}
	cached, err := p.UnitCNY(rates.CacheRead)
	if err != nil {
		return TextUnitPrices{}, err
	}
	output, err := p.UnitCNY(rates.Output)
	if err != nil {
		return TextUnitPrices{}, err
	}
	return TextUnitPrices{Input: input, CachedInput: cached, Output: output}, nil
}
