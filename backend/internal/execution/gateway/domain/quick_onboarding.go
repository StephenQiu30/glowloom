package domain

import (
	"encoding/json"
	"math"
	"sort"
	"strings"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// QuickOnboardingInput selects a versioned preset for an authorized administrator.
type QuickOnboardingInput struct {
	PresetKey string    `json:"preset_key" binding:"required"`
	ScopeID   uuid.UUID `json:"scope_id" binding:"required"`
	ProjectID uuid.UUID `json:"project_id,omitempty"`
}

// ArkQuickOnboarding is the reviewed initial release, independent of public estimate ranges.
type ArkQuickOnboarding struct {
	Resolution           string `json:"resolution"`
	Ratio                string `json:"ratio"`
	TestPrompt           string `json:"test_prompt"`
	TestDurationSeconds  int64  `json:"test_duration_seconds"`
	SaleMicrosPerMillion int64  `json:"sale_micros_per_million"`
	Concurrency          int    `json:"concurrency"`
	RPM                  int    `json:"rpm"`
}

// SeedanceDraft freezes the reviewed rates and geometries for a native release.
// An explicitly reviewed sale rate can override the initial procurement rate.
func (p ArkQuickOnboarding) SeedanceDraft(key, name string, profile ArkVideoEstimateProfile) (Model, Price, MediaInput, error) {
	rates := profile.Resolutions[p.Resolution]
	size, ok := rates.Geometries[p.Ratio]
	if !ok || size.Width <= 0 || size.Height <= 0 || profile.FramesPerSecond <= 0 || profile.PixelsPerToken <= 0 ||
		profile.MinOutputSeconds <= 0 || p.TestDurationSeconds < profile.MinOutputSeconds || p.TestDurationSeconds > profile.MaxOutputSeconds ||
		p.SaleMicrosPerMillion < 0 || rates.CNYPerMillionWithoutVideo <= 0 || rates.CNYPerMillionWithoutVideo > math.MaxInt64/1_000_000 ||
		strings.TrimSpace(p.TestPrompt) == "" {
		return Model{}, Price{}, MediaInput{}, ErrInvalid
	}
	modes := []string{"text2video"}
	adaptive := catalog.UsesAdaptiveSeedanceGeometry(name)
	if catalog.IsSeedanceTokenModel(name) {
		modes = append(modes, "image2video")
	}
	maxSeconds := profile.MaxOutputSeconds
	if rates.CNYPerMillionWithVideo > 0 && profile.MaxReferenceSeconds > 0 {
		modes = append(modes, "omni_reference")
		if adaptive {
			modes = append(modes, "video_edit", "video_extend")
		}
		maxSeconds += profile.MaxReferenceSeconds
	}
	var largest VideoGeometry
	options := make([]string, 0, len(rates.Geometries))
	resolutions := make(map[string]map[string]VideoGeometry, len(profile.Resolutions))
	resolutionNames := make([]string, 0, len(profile.Resolutions))
	for res, rate := range profile.Resolutions {
		resolutions[res] = rate.Geometries
		resolutionNames = append(resolutionNames, res)
		for _, geometry := range rate.Geometries {
			if geometry.Width*geometry.Height > largest.Width*largest.Height {
				largest = geometry
			}
		}
	}
	sort.Strings(resolutionNames)
	resolutionOptions := make([]json.RawMessage, 0, len(resolutionNames))
	for _, option := range resolutionNames {
		raw, _ := json.Marshal(option)
		resolutionOptions = append(resolutionOptions, raw)
	}
	for key := range rates.Geometries {
		options = append(options, key)
	}
	sort.Strings(options)
	ratios := make([]json.RawMessage, 0, len(options))
	for _, key := range options {
		value, _ := json.Marshal(key)
		ratios = append(ratios, value)
	}
	limit, err := ceil(videoFrameTokens(maxSeconds, largest, profile.FramesPerSecond, profile.PixelsPerToken))
	if err != nil {
		return Model{}, Price{}, MediaInput{}, err
	}
	purchase := Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1", Output: rates.CNYPerMillionWithoutVideo * 1_000_000, VideoReferenceOutput: rates.CNYPerMillionWithVideo * 1_000_000, VideoRates: ArkVideoPublishedRates(profile)}
	sale := purchase
	if p.SaleMicrosPerMillion > 0 {
		sale.Output = p.SaleMicrosPerMillion
		sale.VideoReferenceOutput = p.SaleMicrosPerMillion
		sale.VideoRates = ArkVideoPublishedRates(profile)
		for resolution := range sale.VideoRates {
			sale.VideoRates[resolution] = VideoRates{Output: p.SaleMicrosPerMillion, Reference: p.SaleMicrosPerMillion}
		}
	}
	purchaseCap, err := purchase.UpperCost(0, limit)
	if err != nil {
		return Model{}, Price{}, MediaInput{}, err
	}
	resolution, _ := json.Marshal(p.Resolution)
	ratio, _ := json.Marshal(p.Ratio)
	duration, _ := json.Marshal(p.TestDurationSeconds)
	minimum, maximum := float64(profile.MinOutputSeconds), float64(profile.MaxOutputSeconds)
	m := Model{
		PresetKey: key, Name: name, Protocol: "media", Capability: "video.generate", Modes: modes,
		Price: sale, MaxInput: 1, MaxOutput: limit, PurchaseCap: purchaseCap, OutputPolicy: "provider_success_v1",
		Parameters: map[string]Parameter{
			"resolution": {Type: "string", Default: resolution, Enum: resolutionOptions},
			"ratio":      {Type: "string", Default: ratio, Enum: ratios},
			"duration":   {Type: "integer", Default: duration, Min: &minimum, Max: &maximum},
		},
		VideoMetering: &VideoMetering{ReferenceTable: profile.ReferenceTable, Resolution: p.Resolution, FramesPerSecond: profile.FramesPerSecond,
			PixelsPerToken: profile.PixelsPerToken, Geometries: rates.Geometries, Resolutions: resolutions,
			ReferenceFloorNumerator: profile.ReferenceFloorNumerator, ReferenceFloorDenominator: profile.ReferenceFloorDenominator,
			MinReferenceSeconds: profile.MinReferenceSeconds, MaxReferenceSeconds: profile.MaxReferenceSeconds},
	}
	if limits := catalog.SeedanceReferences(name); limits.Image != 0 {
		m.VideoMetering.References = &limits
		m.Parameters["generate_audio"] = Parameter{Type: "boolean", Default: json.RawMessage("true")}
		m.Parameters["watermark"] = Parameter{Type: "boolean", Default: json.RawMessage("false")}
	}
	if adaptive {
		ratioParameter := m.Parameters["ratio"]
		ratioParameter.ForModes = []string{"text2video", "omni_reference"}
		m.Parameters["ratio"] = ratioParameter
		durationParameter := m.Parameters["duration"]
		durationParameter.ForModes = []string{"text2video", "image2video", "omni_reference", "video_extend"}
		m.Parameters["duration"] = durationParameter
		m.VideoMetering.AdaptiveInputs = true
	}
	raw, err := json.Marshal(m)
	if err != nil {
		return Model{}, Price{}, MediaInput{}, err
	}
	m.ID = uuid.NewSHA1(uuid.NameSpaceURL, raw)
	probe := MediaInput{Model: m.Name, Capability: m.Capability, Mode: "text2video", OutputCount: 1, Prompt: p.TestPrompt}
	return m, purchase, probe, m.Validate()
}
