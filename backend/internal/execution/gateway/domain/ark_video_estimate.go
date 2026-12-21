package domain

import "math/big"

// ArkVideoEstimateProfile is a catalogue snapshot of the public calculator rules.
type ArkVideoEstimateProfile struct {
	ReferenceTable            *ReferenceTokenTable            `json:"reference_table,omitempty"`
	FramesPerSecond           int64                           `json:"frames_per_second"`
	PixelsPerToken            int64                           `json:"pixels_per_token"`
	ReferenceFloorNumerator   int64                           `json:"reference_floor_numerator"`
	ReferenceFloorDenominator int64                           `json:"reference_floor_denominator"`
	MinReferenceSeconds       int64                           `json:"min_reference_seconds"`
	MaxReferenceSeconds       int64                           `json:"max_reference_seconds"`
	MinOutputSeconds          int64                           `json:"min_output_seconds"`
	MaxOutputSeconds          int64                           `json:"max_output_seconds"`
	Resolutions               map[string]ArkVideoEstimateRate `json:"resolutions"`
}

// ArkVideoEstimateRate ties the vendor tariffs to the precise sizes at one resolution.
type ArkVideoEstimateRate struct {
	CNYPerMillionWithoutVideo int64                    `json:"cny_per_million_without_video"`
	CNYPerMillionWithVideo    int64                    `json:"cny_per_million_with_video"`
	Geometries                map[string]VideoGeometry `json:"geometries"`
}

// ArkVideoEstimateInput selects a fixed output and the total duration of the input videos.
type ArkVideoEstimateInput struct {
	Model            string `json:"model" binding:"required"`
	Resolution       string `json:"resolution" binding:"required"`
	Ratio            string `json:"ratio" binding:"required"`
	ReferenceSeconds int64  `json:"reference_seconds"`
	OutputSeconds    int64  `json:"output_seconds" binding:"required"`
	Count            int64  `json:"count" binding:"required"`
}

// ArkVideoEstimate is a public CNY estimate formatted for display.
type ArkVideoEstimate struct {
	AmountCNY string `json:"amount_cny"`
}

// Estimate applies Ark's reference-video tariff and calculator floor before multiplying by the count.
func (p ArkVideoEstimateProfile) Estimate(in ArkVideoEstimateInput) (ArkVideoEstimate, error) {
	rate := p.Resolutions[in.Resolution]
	size, ok := rate.Geometries[in.Ratio]
	if !ok || size.Width <= 0 || size.Height <= 0 || p.FramesPerSecond <= 0 || p.PixelsPerToken <= 0 ||
		p.MinOutputSeconds <= 0 || in.OutputSeconds < p.MinOutputSeconds || in.OutputSeconds > p.MaxOutputSeconds ||
		in.Count <= 0 {
		return ArkVideoEstimate{}, ErrInvalid
	}

	terms := VideoTokenTerms{Geometry: size, Seconds: in.OutputSeconds, FramesPerSecond: p.FramesPerSecond, PixelsPerToken: p.PixelsPerToken, MaximumTokens: 1 << 62}
	unitPrice := rate.CNYPerMillionWithoutVideo
	if in.ReferenceSeconds != 0 {
		if p.MinReferenceSeconds <= 0 || in.ReferenceSeconds < p.MinReferenceSeconds || in.ReferenceSeconds > p.MaxReferenceSeconds || in.ReferenceSeconds > 60 {
			return ArkVideoEstimate{}, ErrInvalid
		}
		if err := terms.includeReference(in.Resolution, in.Ratio, in.ReferenceSeconds*1000, p.ReferenceTable, p.ReferenceFloorNumerator, p.ReferenceFloorDenominator); err != nil {
			return ArkVideoEstimate{}, err
		}
		unitPrice = rate.CNYPerMillionWithVideo
	}
	quantity, err := terms.Estimate()
	if unitPrice <= 0 || err != nil {
		return ArkVideoEstimate{}, ErrInvalid
	}
	tokens := big.NewRat(quantity, 1)
	amount := tokens.Mul(tokens, big.NewRat(unitPrice, 1_000_000))
	amount.Mul(amount, big.NewRat(in.Count, 1))
	return ArkVideoEstimate{AmountCNY: amount.FloatString(2)}, nil
}
