package domain

import "encoding/json"

// UsageCount distinguishes a missing counter from zero.
func UsageCount(fields map[string]json.RawMessage, key string, required bool) (int64, error) {
	raw, ok := fields[key]
	if !ok {
		if required {
			return 0, ErrUnknown
		}
		return 0, nil
	}
	var n int64
	if string(raw) == "null" || json.Unmarshal(raw, &n) != nil || n < 0 || n > 1<<40 {
		return 0, ErrUnknown
	}
	return n, nil
}

// ImageUsage verifies the supplier counters at ingestion and settlement.
func ImageUsage(meter string, raw json.RawMessage) (Usage, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return Usage{}, ErrUnknown
	}
	if meter == ReportedImageAmount {
		var cost json.Number
		if json.Unmarshal(fields["cost"], &cost) != nil || cost == "" {
			return Usage{}, ErrUnknown
		}
		return Usage{ProviderAmount: cost}, nil
	}
	if meter != ImageTokens {
		return Usage{}, ErrUnknown
	}
	input, inputErr := UsageCount(fields, "input_tokens", true)
	output, outputErr := UsageCount(fields, "output_tokens", true)
	total, totalErr := UsageCount(fields, "total_tokens", false)
	if inputErr != nil || outputErr != nil || totalErr != nil || input <= 0 || output <= 0 ||
		fields["total_tokens"] != nil && total != input+output ||
		fields["input_tokens_details"] != nil && !imageTokenDetails(fields["input_tokens_details"], input, false) ||
		fields["output_tokens_details"] != nil && !imageTokenDetails(fields["output_tokens_details"], output, true) {
		return Usage{}, ErrUnknown
	}
	return Usage{Input: input, Output: output}, nil
}

func imageTokenDetails(raw json.RawMessage, expected int64, imageOutput bool) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return false
	}
	cached, cacheErr := UsageCount(fields, "cached_tokens", false)
	if cacheErr != nil || cached != 0 {
		return false
	}
	text, textErr := UsageCount(fields, "text_tokens", true)
	image, imageErr := UsageCount(fields, "image_tokens", true)
	return textErr == nil && imageErr == nil && text+image == expected &&
		(!imageOutput && image == 0 || imageOutput && text == 0)
}
