package aigateway

import (
	"encoding/json"
	"slices"
	"strings"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

type catalogReferenceRule struct {
	Types    []string `json:"types"`
	Modes    []string `json:"for_modes"`
	MaxCount int      `json:"max_count"`
	MinCount int      `json:"min_count,omitempty"`
	MaxBytes int64    `json:"max_bytes,omitempty"`
	MaxMS    int64    `json:"max_ms,omitempty"`
}

// catalogMediaReferences intersects a published model's modes and meter with
// its exact preset version. A custom contract exposes only the known driver
// roles for its declared modes, conservatively one asset per role.
func catalogMediaReferences(m domain.Model, adapter, upstream string, raw json.RawMessage) ([]string, json.RawMessage) {
	var source map[string]json.RawMessage
	if m.PresetKey != "" && json.Unmarshal(raw, &source) != nil {
		return []string{"prompt"}, json.RawMessage(`{"max_outputs":1}`)
	}
	limits := map[string]any{"max_outputs": m.MaxMediaOutputs()}
	roles := map[string]any{}
	names := []string{}
	kinds := map[string]bool{}
	assetLimit := m.MediaReferenceLimit()
	tariff := m.Price.MediaTariff
	if m.VideoMetering != nil && m.VideoMetering.MaxReferenceSeconds == 0 {
		assetLimit = 2
	} else if tariff != nil && (tariff.Meter == domain.ArkImagePixels || tariff.UsesAuthorizedCeiling()) {
		assetLimit = min(assetLimit, int(tariff.MaxQuantity))
	}
	add := func(mode, key, kind string, minimum, maximum int) {
		rule := catalogReferenceRule{Types: []string{kind}, Modes: []string{mode}, MinCount: minimum, MaxCount: min(1, maximum)}
		if m.PresetKey != "" {
			rule = catalogReferenceRule{}
			if json.Unmarshal(source[key], &rule) != nil || !slices.Contains(rule.Types, kind) ||
				len(rule.Modes) > 0 && !slices.Contains(rule.Modes, mode) {
				return
			}
			rule.Modes = []string{mode}
			rule.MinCount = max(rule.MinCount, minimum)
		}
		rule.Types = []string{kind}
		rule.MaxCount = min(rule.MaxCount, maximum, assetLimit)
		if rule.MaxCount < max(1, rule.MinCount) {
			return
		}
		if existing, ok := roles[key].(catalogReferenceRule); ok {
			if !slices.Contains(existing.Types, kind) {
				existing.Types = append(existing.Types, kind)
			}
			if !slices.Contains(existing.Modes, mode) {
				existing.Modes = append(existing.Modes, mode)
			}
			rule.Types, rule.Modes = existing.Types, existing.Modes
			rule.MinCount = min(rule.MinCount, existing.MinCount)
			rule.MaxCount = max(rule.MaxCount, existing.MaxCount)
		} else {
			names = append(names, key)
		}
		roles[key] = rule
		kinds[kind] = true
	}
	ark := adapter == "volcengine_ark" || adapter == "byteplus"
	for _, mode := range m.Modes {
		if tariff != nil && tariff.ArkAudio != nil && adapter == "volcengine_ark" {
			switch mode {
			case catalog.ArkAudioReference:
				add(mode, "reference_image", "image", 0, 1)
				add(mode, "reference_audio", "audio", 0, catalog.ArkAudioMaxTracks)
			case catalog.ArkAudioVideo:
				add(mode, "reference_video", "video", 1, 1)
				add(mode, "reference_audio", "audio", 0, catalog.ArkAudioMaxTracks)
			case catalog.ArkAudioTranslate:
				add(mode, "dubbing_video", "video", 1, 1)
			case catalog.ArkAudioSeparate:
				add(mode, "separate_audio", "audio", 1, 1)
			}
			continue
		}
		switch mode {
		case "image_layers":
			if tariff != nil && tariff.Image != nil && tariff.Image.LayerMax > 0 {
				add(mode, "reference_image", "image", 1, 1)
			}
		case "image2image":
			if m.Capability == "image.generate" && (ark || adapter == "openrouter") {
				if tariff != nil && tariff.Meter == domain.ArkImagePixels {
					add(mode, "reference_image", "image", 1, assetLimit)
				} else {
					add(mode, "reference_image", "image", 0, assetLimit)
					add(mode, "subject", "image", 0, assetLimit)
				}
			}
		case "image2video":
			if m.Capability == "video.generate" && (ark || adapter == "openrouter") {
				add(mode, "first_frame", "image", 1, 1)
				add(mode, "last_frame", "image", 0, 1)
			}
		case "omni_reference", "video_edit", "video_extend":
			if m.Capability == "video.generate" && (ark || adapter == "openrouter") {
				add(mode, "reference_image", "image", 0, assetLimit)
				if m.VideoMetering == nil {
					add(mode, "subject", "image", 0, assetLimit)
				}
				if ark && m.PresetKey != "" {
					for _, kind := range []string{"audio", "video"} {
						add(mode, "reference_"+kind, kind, 0, assetLimit)
						if m.VideoMetering == nil {
							add(mode, "subject", kind, 0, assetLimit)
						}
					}
				}
			}
		case "avatar", "motion":
			if m.Capability == "video.generate" && (mode == "avatar" && adapter == "volcengine_avatar" && upstream == catalog.VolcengineAvatarModel || mode == "motion" && adapter == "volcengine_motion" && upstream == catalog.VolcengineMotionModel) {
				add(mode, "character_image", "image", 1, 1)
				if mode == "avatar" {
					add(mode, "driving_audio", "audio", 1, 1)
				} else {
					add(mode, "driving_video", "video", 1, 1)
				}
			}
		case "omni_audio":
			if m.Capability == "audio.generate" && adapter == "volcengine_speech" && upstream == catalog.VolcengineOmniAudioModel {
				add(mode, "reference_image", "image", 0, 1)
				add(mode, "reference_audio", "audio", 0, 3)
			}
		}
	}
	for key, value := range source {
		if !strings.HasPrefix(key, "_total_") || !kinds[strings.TrimSuffix(strings.TrimPrefix(key, "_total_"), "s")] {
			continue
		}
		var maximum int
		if json.Unmarshal(value, &maximum) == nil && maximum > 0 {
			roles[key] = min(maximum, assetLimit)
		}
	}
	if len(roles) > 0 {
		limits["roles"] = roles
	}
	slices.Sort(names)
	data, _ := json.Marshal(limits)
	return append([]string{"prompt"}, names...), data
}
