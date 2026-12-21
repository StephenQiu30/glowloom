package domain

import (
	"time"

	"github.com/google/uuid"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

// OpenAIChatTextV1 is a text-only Standard contract with a mandatory usage receipt.
const OpenAIChatTextV1 = "openai_chat_text_v1"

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
		case ArkImagePixels:
			return m.Capability == "image.generate" && m.Price.MediaTariff != nil && m.Price.MediaTariff.Meter == ArkImagePixels && m.VideoMetering == nil
		case ArkVideoTokens:
			return m.Capability == "video.generate" && m.VideoMetering != nil && m.VideoMetering.ReferenceTable != nil && len(m.Price.VideoRates) > 0
		}
		return false
	}
	return r.MaxSupplementCredits == 0 && r.ResponseModel != "" && r.Limits.valid() && r.Driver == OpenAIChatTextV1 &&
		m.Protocol == "chat" && m.Capability == "text.generate" && !m.Tools &&
		r.ContextTokens >= m.MaxInput && r.ContextTokens >= m.MaxOutput &&
		m.Price.TextTariff != nil && m.VideoMetering == nil && len(m.Parameters) == 0 && len(m.Modes) == 0
}

// CheckTextUsage rejects unmetered or unsupported usage before any debit.
// Cache reads are included in the input total.
func (m Model) CheckTextUsage(u Usage, quote TextQuote) error {
	if m.Release == nil || u.Validate() != nil || u.Input == 0 || u.Input > quote.InputBound ||
		u.Output > quote.OutputLimit || u.Input+u.Output > m.Release.ContextTokens ||
		u != (Usage{Input: u.Input, CacheRead: u.CacheRead, Output: u.Output}) {
		return ErrUnknown
	}
	return nil
}

// TextUnitPrices is an exact per-million CNY projection, never a billing input.
type TextUnitPrices struct {
	Input       string `json:"input"`
	CachedInput string `json:"cached_input"`
	Output      string `json:"output"`
}

// FlatTextCNY projects a validated single-band release for catalog display.
// No rounding to micro-units or credits until real usage is aggregated.
func (p Price) FlatTextCNY() (TextUnitPrices, error) {
	if p.Validate() != nil || p.TextTariff == nil || len(p.TextTariff.Tiers) != 1 || p.TextTariff.OffPeak != nil {
		return TextUnitPrices{}, ErrInvalid
	}
	rates := p.TextTariff.Tiers[0]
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
