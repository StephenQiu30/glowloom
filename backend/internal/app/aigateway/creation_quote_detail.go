package aigateway

import (
	"encoding/json"
	"strconv"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// Project the original quote even on a retry after a price change. Creators
// see the final sales units without procurement terms or intermediate rates.
func creationQuoteDetail(quote pg.Quote) (json.RawMessage, error) {
	call := quote.Call
	variable := call.MediaEstimate != nil && call.MediaEstimate.Variable
	details := map[string]any{"version": "gateway.v1", "unit": "credits", "exact_credits": strconv.FormatInt(quote.Credits, 10), "model_version": call.Model.VersionID()}
	if quote.WalletBlock != "" {
		details["wallet_block"] = quote.WalletBlock
	}
	if variable {
		authorized, err := call.AuthorizedCredits()
		if err != nil {
			return nil, err
		}
		details["reserved_credits"] = strconv.FormatInt(quote.Credits, 10)
		details["authorized_credits"] = strconv.FormatInt(authorized, 10)
		details["amount_kind"] = "actual_usage"
		if call.MediaEstimate.Kind == "estimate" {
			details["estimated_credits"] = quote.Credits
		}
		details["unit"] = call.MediaEstimate.Basis
	} else {
		details["maximum_credits"] = quote.Credits
	}
	if call.Model.VideoMetering != nil {
		if err := videoQuoteDetail(details, quote, variable); err != nil {
			return nil, err
		}
	} else if tariff := call.Model.Price.MediaTariff; call.Model.Release != nil && tariff != nil && tariff.Image != nil {
		if err := imageQuoteDetail(details, call, *tariff.Image); err != nil {
			return nil, err
		}
	}
	if tariff := call.Model.Price.MediaTariff; tariff != nil &&
		!variable && (tariff.UsesAuthorizedCeiling() || call.Model.UsesOutputVideoDuration()) {
		details["amount_kind"] = "maximum"
		details["max_charge_credits"] = strconv.FormatInt(quote.Credits, 10)
		details["currency"] = call.Model.Price.Currency
		details["fx_rate_to_cny"] = call.Model.Price.FX
		details["unit"] = "per_image"
		if call.Model.UsesOutputVideoDuration() {
			details["unit"] = "per_second"
			details["unit_quantity"] = tariff.UnitSize
			details["unit_price"] = tariff.UnitPrice
			details["quantity"] = tariff.MaxQuantity
		}
	}
	return canonical(details), nil
}

func videoQuoteDetail(details map[string]any, quote pg.Quote, variable bool) error {
	call := quote.Call
	price := call.Model.Price
	tokens, err := call.QuotedVideoTokens()
	if err != nil {
		return err
	}
	details["unit"] = "per_million_video_tokens"
	var input domain.MediaInput
	if err := json.Unmarshal(call.Raw, &input); err != nil {
		return err
	}
	rate, err := price.VideoUnitPrice(input.VideoUsage(tokens))
	if err != nil {
		return err
	}
	if call.Model.Release != nil {
		sale, err := price.UnitMicrosCNY(rate)
		if err != nil {
			return err
		}
		details["sale_unit_cny"] = sale
	} else {
		details["currency"] = price.Currency
		details["unit_price_micros"] = rate
	}
	details["estimated_tokens"] = tokens
	details["estimated_credits"] = quote.Credits
	if !variable {
		details["max_charge_credits"] = strconv.FormatInt(quote.Credits, 10)
	}

	return nil
}

func imageQuoteDetail(details map[string]any, call domain.Call, tariff domain.ImagePixelTariff) error {
	var in domain.MediaInput
	if err := json.Unmarshal(call.Raw, &in); err != nil {
		return err
	}
	details["max_outputs"] = in.ImageLayerCount(tariff)
	if pixels, ok := in.EstimatedImagePixels(); ok {
		sale, err := call.Model.Price.ImageUnitCNY(pixels, in.Mode == "image_layers")
		if err != nil {
			return err
		}
		details["sale_unit_cny"] = sale
	}
	if refs := int64(len(in.References)); refs > 0 {
		details["reference_image_count"] = refs
		details["free_reference_images"] = min(refs, tariff.FreeReferenceImages)
		if refs > tariff.FreeReferenceImages {
			sale, err := call.Model.Price.UnitCNY(tariff.ReferenceUnitPrice)
			if err != nil {
				return err
			}
			details["reference_unit_cny"] = sale
		}
	}
	return nil
}
