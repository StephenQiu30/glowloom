package domain

import "math/big"

const ArkAudioDuration = "ark_audio_duration_v1"

const (
	ArkAudioText          = "text2audio"
	ArkAudioReference     = "omni_audio"
	ArkAudioVideo         = "video_dubbing"
	ArkAudioTranslate     = "video_translation"
	ArkAudioSeparate      = "audio_separation"
	ArkAudioMaxDurationMS = 360000
	ArkAudioMaxTracks     = 6
)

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
		ArkAudioText: a.Generation, ArkAudioReference: a.Generation,
		ArkAudioVideo: a.VideoDubbing, ArkAudioTranslate: a.Translation, ArkAudioSeparate: a.Separation,
	}
}

func (a ArkAudioTariff) limitMS(mode string) int64 {
	if mode == ArkAudioSeparate {
		return ArkAudioMaxDurationMS * ArkAudioMaxTracks
	}
	return ArkAudioMaxDurationMS
}

func (a ArkAudioTariff) cost(mode string, milliseconds int64) (*big.Rat, error) {
	raw := a.rates()[mode]
	if !positiveRate(raw) || milliseconds <= 0 || milliseconds > a.limitMS(mode) {
		return nil, ErrUnknown
	}
	rate, _ := new(big.Rat).SetString(raw)
	return rate.Mul(rate, big.NewRat(milliseconds*1000000, 60000)), nil
}

// ValidateArkAudioInput checks the mutually exclusive provider task shapes
// before a user can confirm a quote.
func ValidateArkAudioInput(in MediaInput) error {
	roles := map[string]int{}
	for _, ref := range in.References {
		roles[ref.Role]++
	}
	var valid bool
	switch in.Mode {
	case ArkAudioText:
		valid = len(in.References) == 0
	case ArkAudioReference:
		audio, image := roles["reference_audio"], roles["reference_image"]
		valid = audio == len(in.References) && audio > 0 && audio <= ArkAudioMaxTracks || image == 1 && len(in.References) == 1
	case ArkAudioVideo:
		audio := roles["reference_audio"]
		valid = roles["reference_video"] == 1 && audio <= ArkAudioMaxTracks && len(in.References) == 1+audio
	case ArkAudioTranslate:
		language, _ := in.Params["target_language"].(string)
		valid = roles["dubbing_video"] == 1 && len(in.References) == 1 && language != "" && in.Prompt == ""
	case ArkAudioSeparate:
		valid = roles["separate_audio"] == 1 && len(in.References) == 1
	}
	if !valid {
		return ErrInvalid
	}
	return nil
}

// ArkAudioUpperCost uses this task's supplier limit for procurement admission.
func (p Price) ArkAudioUpperCost(mode string) (int64, error) {
	if p.Validate() != nil || p.MediaTariff == nil || p.MediaTariff.ArkAudio == nil {
		return 0, ErrInvalid
	}
	return p.Cost(Usage{AudioMode: mode, AudioDurationMS: p.MediaTariff.ArkAudio.limitMS(mode)})
}
