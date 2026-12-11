package domain

// Ark audio modes and limits are shared by catalog validation and gateway admission.
const (
	ArkAudioText          = "text2audio"
	ArkAudioReference     = "omni_audio"
	ArkAudioVideo         = "video_dubbing"
	ArkAudioTranslate     = "video_translation"
	ArkAudioSeparate      = "audio_separation"
	ArkAudioMaxDurationMS = 360000
	ArkAudioMaxTracks     = 6
)

// ValidArkAudioInput enforces the input shape of each Seed Audio task.
func ValidArkAudioInput(mode, prompt, targetLanguage string, references []string) bool {
	roles := make(map[string]int)
	for _, role := range references {
		roles[role]++
	}
	var valid bool
	switch mode {
	case ArkAudioText:
		valid = len(references) == 0
	case ArkAudioReference:
		audio, image := roles["reference_audio"], roles["reference_image"]
		valid = audio == len(references) && audio > 0 && audio <= ArkAudioMaxTracks || image == 1 && len(references) == 1
	case ArkAudioVideo:
		audio := roles["reference_audio"]
		valid = roles["reference_video"] == 1 && audio <= ArkAudioMaxTracks && len(references) == 1+audio
	case ArkAudioTranslate:
		valid = roles["dubbing_video"] == 1 && len(references) == 1 && targetLanguage != "" && prompt == ""
	case ArkAudioSeparate:
		valid = roles["separate_audio"] == 1 && len(references) == 1
	}
	return valid
}
