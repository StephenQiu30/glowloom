package domain

import (
	"encoding/json"
	"math/big"
	"slices"

	"github.com/google/uuid"
)

// VideoMetering contains the reviewed geometry and reference policy for a video model.
// MaxOutput on the published model bounds supported estimates and procurement.
type VideoMetering struct {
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
	size, ok := geometry[ratio]
	seconds, integer := in.Params["duration"].(float64)
	if !ok || !integer || seconds <= 0 ||
		seconds > 1<<40 || seconds != float64(int64(seconds)) {
		return VideoTokenTerms{}, ErrInvalid
	}
	effectiveSeconds := int64(seconds)
	var remainder int64
	if VideoHasReference(in) {
		var ms int64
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
		floor := (effectiveSeconds*v.ReferenceFloorNumerator + v.ReferenceFloorDenominator - 1) / v.ReferenceFloorDenominator
		billableMS := max(floor*1000, ms)
		effectiveSeconds += billableMS / 1000
		remainder = billableMS % 1000
	}
	return VideoTokenTerms{
		Geometry: size, Seconds: effectiveSeconds, ReferenceRemainderMS: remainder, FramesPerSecond: v.FramesPerSecond,
		PixelsPerToken: v.PixelsPerToken, MinimumTokens: v.MinimumTokens, MaximumTokens: m.MaxOutput,
	}, nil
}

// Estimate calculates the estimate locally for callers still on the Go execution path.
func (v VideoTokenTerms) Estimate() (int64, error) {
	if v.Seconds <= 0 || v.Geometry.Width <= 0 || v.Geometry.Height <= 0 ||
		v.FramesPerSecond <= 0 || v.PixelsPerToken <= 0 || v.MinimumTokens < 0 {
		return 0, ErrInvalid
	}
	tokens := videoFrameTokens(v.Seconds, v.Geometry, v.FramesPerSecond, v.PixelsPerToken)
	if v.ReferenceRemainderMS > 0 {
		fraction := videoFrameTokens(v.ReferenceRemainderMS, v.Geometry, v.FramesPerSecond, v.PixelsPerToken)
		tokens.Add(tokens, fraction.Quo(fraction, big.NewRat(1000, 1)))
	}
	quantity, err := ceil(tokens)
	quantity = max(quantity, v.MinimumTokens)
	if err != nil || quantity <= 0 || quantity > v.MaximumTokens {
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

func VideoHasReference(in MediaInput) bool {
	return slices.ContainsFunc(in.References, func(ref Reference) bool { return ref.Role == "reference_video" })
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
		if visual {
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
			return mode != "text2video" && mode != "image2video" && (mode != "omni_reference" || m.VideoMetering.MaxReferenceSeconds == 0 || m.Price.VideoReferenceOutput == 0)
		}) &&
		m.Parameters["aspect_ratio"].Type == "" && m.Parameters["duration_ms"].Type == ""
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

func (in MediaInput) VideoUsage(tokens int64) Usage {
	resolution, _ := in.Params["resolution"].(string)
	return Usage{Output: tokens, VideoResolution: resolution, VideoReference: VideoHasReference(in)}
}

// IsVideoUsage verifies that only the provider's billable video quantity is present.
func (u Usage) IsVideoUsage() bool {
	return u.Output > 0 && u.Input == 0 && u.CacheRead == 0 && u.CacheWrite == 0 && u.Validate() == nil
}
