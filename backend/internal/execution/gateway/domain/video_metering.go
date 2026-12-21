package domain

import (
	"encoding/json"
	"maps"
	"math"
	"math/big"
	"slices"
	"sort"
	"strconv"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// VideoMetering contains the reviewed geometry and reference policy for a video model.
// MaxOutput on the published model bounds supported estimates and procurement.
type VideoMetering struct {
	ReferenceTable            *ReferenceTokenTable                `json:"reference_table,omitempty"`
	References                *catalog.SeedanceReferenceLimits    `json:"references,omitempty"`
	AdaptiveInputs            bool                                `json:"adaptive_inputs,omitempty"`
	Resolution                string                              `json:"resolution"`
	FramesPerSecond           int64                               `json:"frames_per_second"`
	PixelsPerToken            int64                               `json:"pixels_per_token"`
	MinimumTokens             int64                               `json:"minimum_tokens,omitempty"`
	Geometries                map[string]VideoGeometry            `json:"geometries"`
	Resolutions               map[string]map[string]VideoGeometry `json:"resolutions,omitempty"`
	ReferenceFloorNumerator   int64                               `json:"reference_floor_numerator,omitempty"`
	ReferenceFloorDenominator int64                               `json:"reference_floor_denominator,omitempty"`
	MinReferenceSeconds       int64                               `json:"min_reference_seconds,omitempty"`
	MaxReferenceSeconds       int64                               `json:"max_reference_seconds,omitempty"`
}

// VideoRates holds the selected supplier's CNY micro-units per million tokens.
type VideoRates struct {
	Output    int64 `json:"output"`
	Reference int64 `json:"reference"`
}

func (p Price) videoRates(resolution string) (VideoRates, error) {
	if resolution == "" || len(p.VideoRates) == 0 {
		return VideoRates{Output: p.Output, Reference: p.VideoReferenceOutput}, nil
	}
	rate, ok := p.VideoRates[resolution]
	if !ok {
		return VideoRates{}, ErrInvalid
	}
	return rate, nil
}

// VideoUnitPrice resolves the frozen rate used by this request's estimated or actual tokens.
func (p Price) VideoUnitPrice(u Usage) (int64, error) {
	rates, err := p.videoRates(u.VideoResolution)
	if err != nil {
		return 0, err
	}
	if u.VideoReference {
		if rates.Reference <= 0 {
			return 0, ErrUnknown
		}
		return rates.Reference, nil
	}
	return rates.Output, nil
}

// ArkVideoPublishedRates returns the published video rates for the estimate profile.
func ArkVideoPublishedRates(profile ArkVideoEstimateProfile) map[string]VideoRates {
	rates := make(map[string]VideoRates, len(profile.Resolutions))
	for resolution, rate := range profile.Resolutions {
		rates[resolution] = VideoRates{Output: rate.CNYPerMillionWithoutVideo * 1000000, Reference: rate.CNYPerMillionWithVideo * 1000000}
	}
	return rates
}

// VideoGeometry is the reviewed pixel size for one output aspect ratio.
type VideoGeometry struct {
	Width  int64 `json:"width"`
	Height int64 `json:"height"`
}

// VideoTokenTerms is the meter input derived from a published model and normalized request.
type VideoTokenTerms struct {
	Geometry             VideoGeometry
	Seconds              int64
	ReferenceRemainderMS int64
	FramesPerSecond      int64
	PixelsPerToken       int64
	MinimumTokens        int64
	MaximumTokens        int64
}

func (m VideoMetering) valid(limit int64) bool {
	if m.Resolution == "" || m.FramesPerSecond <= 0 || m.PixelsPerToken <= 0 ||
		m.MinimumTokens < 0 || m.MinimumTokens > limit || len(m.Geometries) == 0 {
		return false
	}
	for ratio, size := range m.Geometries {
		if ratio == "" || ratio == "adaptive" || size.Width <= 0 || size.Height <= 0 {
			return false
		}
	}
	return m.MaxReferenceSeconds == 0 || m.ReferenceFloorNumerator > 0 &&
		m.ReferenceFloorDenominator >= m.ReferenceFloorNumerator &&
		m.MinReferenceSeconds > 0 && m.MaxReferenceSeconds >= m.MinReferenceSeconds && m.MaxReferenceSeconds <= 60
}

// VideoTokenTerms resolves the approved geometry and bounds for a fixed-duration output.
func (m Model) VideoTokenTerms(in MediaInput) (VideoTokenTerms, error) {
	v := m.VideoMetering
	if v == nil || !v.valid(m.MaxOutput) {
		return VideoTokenTerms{}, ErrInvalid
	}
	resolution, _ := in.Params["resolution"].(string)
	ratio, _ := in.Params["ratio"].(string)
	geometry := v.Geometries
	if len(v.Resolutions) > 0 {
		geometry = v.Resolutions[resolution]
	} else if resolution != v.Resolution {
		return VideoTokenTerms{}, ErrInvalid
	}
	if m.AdaptiveVideoMode(in.Mode) && ratio != "" {
		return VideoTokenTerms{}, ErrInvalid
	}
	if m.AdaptiveVideoMode(in.Mode) {
		ratio = m.adaptiveEstimateRatio(in, geometry)
	}
	size, ok := geometry[ratio]
	seconds, integer := in.Params["duration"].(float64)
	if in.Mode == "video_edit" {
		for _, ref := range in.References {
			if ref.Role == "reference_video" {
				seconds, integer = float64(ref.DurationMS)/1000, true
				break
			}
		}
		if len(in.References) == 0 {
			integer = json.Unmarshal(m.Parameters["duration"].Default, &seconds) == nil
		}
	}
	if !ok || !integer || seconds <= 0 ||
		seconds > 1<<40 || in.Mode != "video_edit" && seconds != float64(int64(seconds)) {
		return VideoTokenTerms{}, ErrInvalid
	}
	terms := VideoTokenTerms{Geometry: size, Seconds: int64(seconds), ReferenceRemainderMS: int64(math.Round(seconds*1000)) % 1000, FramesPerSecond: v.FramesPerSecond,
		PixelsPerToken: v.PixelsPerToken, MinimumTokens: v.MinimumTokens, MaximumTokens: m.MaxOutput}
	if VideoHasReference(in) {
		var ms int64
		// Before a clip is selected, price edit and extension at their video-input rate.
		if len(in.References) == 0 {
			ms = v.MinReferenceSeconds * 1000
			if in.Mode == "video_edit" {
				ms = max(ms, int64(math.Round(seconds*1000)))
			}
		}
		for _, ref := range in.References {
			if ref.Role == "reference_video" {
				if ref.DurationMS < 1 || ref.DurationMS > v.MaxReferenceSeconds*1000 {
					return VideoTokenTerms{}, ErrInvalid
				}
				ms += ref.DurationMS
			}
		}
		if v.MaxReferenceSeconds == 0 || ms < v.MinReferenceSeconds*1000 || ms > v.MaxReferenceSeconds*1000 {
			return VideoTokenTerms{}, ErrInvalid
		}
		if err := terms.includeReference(resolution, ratio, ms, v.ReferenceTable, v.ReferenceFloorNumerator, v.ReferenceFloorDenominator); err != nil {
			return VideoTokenTerms{}, err
		}
	}
	return terms, nil
}

// ReferenceTokenTable is the reviewed minimum for each complete output
// specification. The first element of each row is for four seconds.
type ReferenceTokenTable struct {
	Version string                        `json:"version"`
	Values  map[string]map[string][]int64 `json:"values"`
}

// Minimum returns the reviewed floor for an output with a reference video.
func (t ReferenceTokenTable) Minimum(resolution, ratio string, seconds int64) (int64, error) {
	switch ratio {
	case "9:16":
		ratio = "16:9"
	case "3:4":
		ratio = "4:3"
	}
	row := t.Values[resolution][ratio]
	index := seconds - 4
	if t.Version == "" || index < 0 || index >= int64(len(row)) || row[index] <= 0 {
		return 0, ErrInvalid
	}
	return row[index], nil
}

// The calculator minimum is a token floor, never synthetic footage or
// supplier usage. Older frozen contracts retain their original estimator.
func (t *VideoTokenTerms) includeReference(resolution, ratio string, ms int64, table *ReferenceTokenTable, numerator, denominator int64) error {
	if ms <= 0 || ms > 60000 || t.Seconds <= 0 || t.Seconds > 1<<40 {
		return ErrInvalid
	}
	if table != nil {
		output := t.Seconds
		if t.ReferenceRemainderMS > 0 {
			output++
		}
		floor, err := table.Minimum(resolution, ratio, output)
		if err != nil || floor > t.MaximumTokens {
			return ErrInvalid
		}
		t.MinimumTokens = max(t.MinimumTokens, floor)
	} else {
		if numerator <= 0 || denominator < numerator {
			return ErrInvalid
		}
		seconds := float64(t.Seconds) + float64(t.ReferenceRemainderMS)/1000
		floor := int64(math.Ceil(seconds * float64(numerator) / float64(denominator)))
		ms = max(ms, 1000*floor)
	}
	total := ms + t.ReferenceRemainderMS
	t.Seconds += total / 1000
	t.ReferenceRemainderMS = total % 1000
	return nil
}

// MediaReferenceLimit returns the allowed number of media references for the generation mode.
func (m Model) MediaReferenceLimit() int {
	if m.VideoMetering == nil {
		return MaxMediaReferences
	}
	if limits := m.VideoMetering.References; limits != nil {
		return max(2, limits.Image+limits.Video+limits.Audio)
	}
	return MaxMediaReferences
}

// AdaptiveVideoMode reports whether the mode uses adaptive video metering.
func (m Model) AdaptiveVideoMode(mode string) bool {
	return m.VideoMetering != nil && m.VideoMetering.AdaptiveInputs &&
		slices.Contains([]string{"image2video", "video_edit", "video_extend"}, mode)
}

func (m Model) adaptiveEstimateRatio(in MediaInput, geometries map[string]VideoGeometry) string {
	var defaultRatio string
	_ = json.Unmarshal(m.Parameters["ratio"].Default, &defaultRatio)
	role := "first_frame"
	if in.Mode != "image2video" {
		role = "reference_video"
	}
	for _, ref := range in.References {
		if ref.Role != role || ref.Geometry == nil || ref.Geometry.Width <= 0 || ref.Geometry.Height <= 0 {
			continue
		}
		input := float64(ref.Geometry.Width) / float64(ref.Geometry.Height)
		best := math.Inf(1)
		keys := slices.Collect(maps.Keys(geometries))
		sort.Strings(keys)
		for _, key := range keys {
			size := geometries[key]
			if size.Width <= 0 || size.Height <= 0 {
				continue
			}
			difference := math.Abs(math.Log(input / (float64(size.Width) / float64(size.Height))))
			if difference < best {
				best, defaultRatio = difference, key
			}
		}
		break
	}
	return defaultRatio
}

// Estimate calculates the estimate locally for callers still on the Go execution path.
func (t VideoTokenTerms) Estimate() (int64, error) {
	if t.Seconds <= 0 || t.Geometry.Width <= 0 || t.Geometry.Height <= 0 ||
		t.FramesPerSecond <= 0 || t.PixelsPerToken <= 0 || t.MinimumTokens < 0 {
		return 0, ErrInvalid
	}
	tokens := videoFrameTokens(t.Seconds, t.Geometry, t.FramesPerSecond, t.PixelsPerToken)
	if t.ReferenceRemainderMS > 0 {
		fraction := videoFrameTokens(t.ReferenceRemainderMS, t.Geometry, t.FramesPerSecond, t.PixelsPerToken)
		tokens.Add(tokens, fraction.Quo(fraction, big.NewRat(1000, 1)))
	}
	quantity, err := ceil(tokens)
	quantity = max(quantity, t.MinimumTokens)
	if err != nil || quantity <= 0 || quantity > t.MaximumTokens {
		return 0, ErrInvalid
	}
	return quantity, nil
}

// videoFrameTokens keeps the frame-based estimate exact until the caller's rounding boundary.
func videoFrameTokens(seconds int64, size VideoGeometry, fps, divisor int64) *big.Rat {
	tokens := big.NewInt(seconds)
	for _, factor := range []int64{size.Width, size.Height, fps} {
		tokens.Mul(tokens, big.NewInt(factor))
	}
	return new(big.Rat).SetFrac(tokens, big.NewInt(divisor))
}

// VideoHasReference selects the video-input rate for tasks that require a clip,
// including a preview before the clip is selected.
func VideoHasReference(in MediaInput) bool {
	return in.Mode == "video_edit" || in.Mode == "video_extend" ||
		slices.ContainsFunc(in.References, func(ref Reference) bool { return ref.Role == "reference_video" })
}

// ValidateVideoInput admits only the reference roles of the selected native mode.
func (m Model) ValidateVideoInput(project uuid.UUID, in MediaInput, preview bool) error {
	if project == uuid.Nil {
		return ErrInvalid
	}
	textInput := in.Mode == "text2video" && len(in.References) == 0
	if textInput || preview && len(in.References) == 0 {
		return nil
	}
	if limits := m.VideoMetering.References; limits != nil {
		var images, videos, audios int
		var audioMS int64
		for _, ref := range in.References {
			switch ref.Role {
			case "reference_image":
				images++
			case "reference_video":
				videos++
			case "reference_audio":
				audios++
				if ref.DurationMS < m.VideoMetering.MinReferenceSeconds*1000 || ref.DurationMS > m.VideoMetering.MaxReferenceSeconds*1000 {
					return ErrInvalid
				}
				audioMS += ref.DurationMS
			}
		}
		if images > limits.Image || videos > limits.Video || audios > limits.Audio || audioMS > m.VideoMetering.MaxReferenceSeconds*1000 {
			return ErrInvalid
		}
	}
	switch in.Mode {
	case "image2video":
		seen := make(map[string]bool)
		for _, reference := range in.References {
			if seen[reference.Role] || reference.Role != "first_frame" && reference.Role != "last_frame" {
				return ErrInvalid
			}
			seen[reference.Role] = true
		}
		if seen["first_frame"] {
			if m.AdaptiveVideoMode(in.Mode) && !slices.ContainsFunc(in.References, func(ref Reference) bool {
				return ref.Role == "first_frame" && ref.Geometry != nil && ref.Geometry.Width > 0 && ref.Geometry.Height > 0
			}) {
				return ErrInvalid
			}
			return nil
		}
	case "video_edit", "video_extend":
		if !m.AdaptiveVideoMode(in.Mode) {
			return ErrInvalid
		}
		var videos int
		for _, ref := range in.References {
			switch ref.Role {
			case "reference_video":
				if ref.Geometry == nil || ref.Geometry.Width <= 0 || ref.Geometry.Height <= 0 ||
					in.Mode == "video_edit" && ref.DurationMS < 4000 {
					return ErrInvalid
				}
				videos++
			case "reference_image", "reference_audio":
			default:
				return ErrInvalid
			}
		}
		if videos == 1 {
			return nil
		}
	case "omni_reference":
		visual := false
		for _, ref := range in.References {
			switch ref.Role {
			case "reference_image", "reference_video":
				visual = true
			case "reference_audio":
			default:
				return ErrInvalid
			}
		}
		if visual || m.VideoMetering.AdaptiveInputs && len(in.References) > 0 {
			return nil
		}
	}
	return ErrInvalid
}

func (m Model) validVideoContract() bool {
	return m.Protocol == "media" && m.Capability == "video.generate" && m.OutputPolicy == "provider_success_v1" &&
		m.VideoMetering.valid(m.MaxOutput) && m.Parameters["resolution"].Type == "string" &&
		m.Parameters["ratio"].Type == "string" && m.Parameters["duration"].Type == "integer" &&
		!slices.ContainsFunc(m.Modes, func(mode string) bool {
			usesReferences := mode == "omni_reference" || m.AdaptiveVideoMode(mode)
			meteredReferences := m.VideoMetering.MaxReferenceSeconds > 0 && m.Price.VideoReferenceOutput > 0
			return mode != "text2video" && mode != "image2video" && (!usesReferences || !meteredReferences)
		}) &&
		m.Parameters["aspect_ratio"].Type == "" && m.Parameters["duration_ms"].Type == "" &&
		(!m.VideoMetering.AdaptiveInputs ||
			slices.Equal(m.Parameters["ratio"].ForModes, []string{"text2video", "omni_reference"}) &&
				slices.Equal(m.Parameters["duration"].ForModes, []string{"text2video", "image2video", "omni_reference", "video_extend"}))
}

// ReservationCredits reads the frozen media estimate or the legacy reservation.
func (c Call) ReservationCredits() (int64, error) {
	if c.MediaEstimate != nil {
		return c.MediaEstimate.Credits, nil
	}
	if c.Model.VideoMetering == nil {
		return c.Limit, nil
	}
	return c.VideoEstimatedCredits()
}

// QuotedVideoTokens is the user-visible estimate. Prepared calls retain the
// model formula for validation, while a frozen quote can contain a calibration
// from comparable deliveries. Neither is used to price the final receipt.
func (c Call) QuotedVideoTokens() (int64, error) {
	if c.Model.VideoMetering == nil {
		return 0, nil
	}
	tokens := c.EstimatedVideoTokens
	if estimate := c.MediaEstimate; estimate != nil {
		n, err := strconv.ParseInt(estimate.Quantity, 10, 64)
		if err != nil || estimate.Basis != "video_tokens" {
			return 0, ErrInvalid
		}
		tokens = n
	}
	if tokens <= 0 || tokens > c.Model.MaxOutput {
		return 0, ErrInvalid
	}
	return tokens, nil
}

// VideoEstimatedCredits prices the validated estimate at the frozen sale rate.
func (c Call) VideoEstimatedCredits() (int64, error) {
	if c.Model.VideoMetering == nil || c.EstimatedVideoTokens <= 0 {
		return 0, ErrInvalid
	}
	var in MediaInput
	if json.Unmarshal(c.Raw, &in) != nil {
		return 0, ErrInvalid
	}
	micros, err := c.Model.Price.Cost(in.VideoUsage(c.EstimatedVideoTokens))
	if err != nil {
		return 0, err
	}
	return Credits(micros)
}

// AcceptsMediaPrice validates either the legacy fixed contract or a video Token rate.
func (m Model) AcceptsMediaPrice(p Price) bool {
	if p.Validate() != nil || p.ExplicitFree || p.Input != 0 || p.CacheRead != 0 || p.CacheWrite != 0 {
		return false
	}
	if p.MediaTariff != nil || m.Price.MediaTariff != nil {
		return m.VideoMetering == nil && p.MediaTariff != nil && m.Price.MediaTariff != nil &&
			p.MediaTariff.Meter == m.Price.MediaTariff.Meter && p.MediaTariff.Adapter == m.Price.MediaTariff.Adapter && p.MediaTariff.MaxQuantity == m.Price.MediaTariff.MaxQuantity && p.MediaTariff.accepts(m)
	}
	if m.VideoMetering != nil {
		return p.Request == 0 && p.Output > 0 && (m.VideoMetering.MaxReferenceSeconds == 0 || p.VideoReferenceOutput > 0)
	}
	return p.Request > 0 && p.Output == 0
}

// VideoUsage builds the video metering input from the requested output and references.
func (in MediaInput) VideoUsage(tokens int64) Usage {
	resolution, _ := in.Params["resolution"].(string)
	return Usage{Output: tokens, VideoResolution: resolution, VideoReference: VideoHasReference(in)}
}

// IsVideoUsage verifies that only the provider's billable video quantity is present.
func (u Usage) IsVideoUsage() bool {
	return u.Output > 0 && u.Validate() == nil && u == (Usage{Output: u.Output, VideoResolution: u.VideoResolution, VideoReference: u.VideoReference})
}
