package domain

import (
	"math/big"
	"time"

	"github.com/google/uuid"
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

// TextRelease pins a logical model to one reviewed chat mode and two independent
// price books. An absent release denotes a pre-existing execution contract.
type TextRelease struct {
	Limits            ChatLimits `json:"limits"`
	Driver            string     `json:"driver"`
	ID                uuid.UUID  `json:"id"`
	ModeSpecID        uuid.UUID  `json:"mode_spec_id"`
	SaleVersionID     uuid.UUID  `json:"sale_version_id"`
	PurchaseVersionID uuid.UUID  `json:"purchase_version_id"`
	ContextTokens     int64      `json:"context_tokens"`
	ResponseModel     string     `json:"response_model"`
	ValidUntil        time.Time  `json:"valid_until"`
}

// TextQuote records the conservative input bound used for reservation. It is
// never used as supplier usage or substituted for a missing receipt.
type TextQuote struct {
	InputBound      int64
	OutputLimit     int64
	EstimatedMicros int64
}

func (m Model) validTextRelease() bool {
	r := m.Release
	return r != nil && r.ResponseModel != "" && r.Limits.valid() && r.Driver == OpenAIChatTextV1 && r.ID != uuid.Nil && r.ModeSpecID != uuid.Nil && r.SaleVersionID != uuid.Nil &&
		r.PurchaseVersionID != uuid.Nil && r.PurchaseVersionID != r.SaleVersionID &&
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
	convert := func(raw string) (string, error) {
		rate, _ := new(big.Rat).SetString(raw)
		value := p.inCNY(rate)
		digits, exact := value.FloatPrec()
		if !exact {
			return "", ErrInvalid
		}
		return value.FloatString(digits), nil
	}
	rates := p.TextTariff.Tiers[0]
	input, err := convert(rates.Input)
	if err != nil {
		return TextUnitPrices{}, err
	}
	cached, err := convert(rates.CacheRead)
	if err != nil {
		return TextUnitPrices{}, err
	}
	output, err := convert(rates.Output)
	if err != nil {
		return TextUnitPrices{}, err
	}
	return TextUnitPrices{Input: input, CachedInput: cached, Output: output}, nil
}
