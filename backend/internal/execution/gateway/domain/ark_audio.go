package domain

import (
	"math/big"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// ArkAudioDuration identifies the duration-based tariff used for Ark audio output.
const ArkAudioDuration = "ark_audio_duration_v1"

// ArkAudioTariff prices each native task's original output time. The amount for
// separation uses the sum reported across all returned tracks.
type ArkAudioTariff struct {
	Generation   string `json:"generation" binding:"required"`
	VideoDubbing string `json:"video_dubbing" binding:"required"`
	Translation  string `json:"translation" binding:"required"`
	Separation   string `json:"separation" binding:"required"`
}

func (a ArkAudioTariff) rates() map[string]string {
	return map[string]string{
		catalog.ArkAudioText: a.Generation, catalog.ArkAudioReference: a.Generation,
		catalog.ArkAudioVideo: a.VideoDubbing, catalog.ArkAudioTranslate: a.Translation, catalog.ArkAudioSeparate: a.Separation,
	}
}

func (a ArkAudioTariff) limitMS(mode string) int64 {
	if mode == catalog.ArkAudioSeparate {
		return catalog.ArkAudioMaxDurationMS * catalog.ArkAudioMaxTracks
	}
	return catalog.ArkAudioMaxDurationMS
}

func (a ArkAudioTariff) cost(mode string, milliseconds int64) (*big.Rat, error) {
	raw := a.rates()[mode]
	if !positiveRate(raw) || milliseconds <= 0 || milliseconds > a.limitMS(mode) {
		return nil, ErrUnknown
	}
	rate, _ := new(big.Rat).SetString(raw)
	return rate.Mul(rate, big.NewRat(milliseconds*1000000, 60000)), nil
}

// ArkAudioUpperCost uses this task's supplier limit for procurement admission.
func (p Price) ArkAudioUpperCost(mode string) (int64, error) {
	if p.Validate() != nil || p.MediaTariff == nil || p.MediaTariff.ArkAudio == nil {
		return 0, ErrInvalid
	}
	return p.Cost(Usage{AudioMode: mode, AudioDurationMS: p.MediaTariff.ArkAudio.limitMS(mode)})
}
