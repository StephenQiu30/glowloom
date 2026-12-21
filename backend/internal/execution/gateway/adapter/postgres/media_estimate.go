package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"unicode/utf8"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// PreviewMediaCredits uses the normalized request, published sale rules and
// supplier evidence. It leaves the quote and the wallet untouched.
func (s *Store) PreviewMediaCredits(ctx context.Context, call domain.Call) (domain.MediaCreditEstimate, error) {
	if call.Model.VideoMetering != nil {
		tokens, err := s.estimatedVideoUsage(ctx, call)
		if err != nil {
			return domain.MediaCreditEstimate{}, err
		}
		call.EstimatedVideoTokens = tokens
		credits, err := call.VideoEstimatedCredits()
		return domain.MediaCreditEstimate{
			Credits: credits, Kind: "estimate", Basis: "video_tokens", Quantity: strconv.FormatInt(call.EstimatedVideoTokens, 10), Variable: true,
		}, err
	}
	tariff := call.Model.Price.MediaTariff
	if tariff == nil {
		return domain.MediaCreditEstimate{Credits: call.Limit, Kind: "estimate", Basis: "per_request", Quantity: "1"}, nil
	}
	if tariff.Meter == domain.OutputVideoSeconds {
		return s.previewDrivenVideo(ctx, call)
	}
	if tariff.ArkAudio != nil {
		return previewArkAudio(call)
	}
	if call.Model.Capability != "image.generate" {
		basis := "per_second"
		if tariff.Meter == domain.SpeechCharacters {
			var in domain.MediaInput
			if err := json.Unmarshal(call.Raw, &in); err != nil {
				return domain.MediaCreditEstimate{}, err
			}
			chars := int64(utf8.RuneCountInString(in.Prompt))
			if chars == 0 {
				chars = min(100, tariff.MaxQuantity)
			}
			amount, err := call.Model.Price.Cost(domain.Usage{Characters: chars})
			if err != nil {
				return domain.MediaCreditEstimate{}, err
			}
			credits, err := domain.Credits(amount)
			return domain.MediaCreditEstimate{Credits: credits, Kind: "estimate", Basis: "per_1k_chars",
				Quantity: strconv.FormatInt(chars, 10), Variable: true}, err
		}
		return domain.MediaCreditEstimate{Credits: call.Limit, Kind: "maximum", Basis: basis}, nil
	}

	var in domain.MediaInput
	if err := json.Unmarshal(call.Raw, &in); err != nil {
		return domain.MediaCreditEstimate{}, err
	}
	size, _ := in.Params["size"].(string)
	quality, _ := in.Params["quality"].(string)
	estimate := domain.MediaCreditEstimate{Credits: call.Limit, Kind: "maximum", Basis: "per_image", Quantity: "1", Variable: true}
	if tariff.Meter == domain.ArkImagePixels {
		if pixels, ok := in.EstimatedImagePixels(); ok {
			// Layers are a limit supplied by the reviewed request or driver.
			// The hold covers that limit. Only returned artifacts are billed.
			count := in.ImageLayerCount(*tariff.Image)
			layers := in.Mode == "image_layers"
			if count < 1 || count > len(domain.Usage{}.ImagePixels) {
				return estimate, domain.ErrInvalid
			}
			usage := domain.Usage{ImageLayers: layers, ReferenceImages: int64(len(in.References))}
			for i := 0; i < count; i++ {
				usage.ImagePixels[i] = pixels
			}
			estimate.Quantity = strconv.Itoa(count)
			cost, err := call.Model.Price.Cost(usage)
			if err != nil {
				return estimate, err
			}
			estimate.Credits, err = domain.Credits(cost)
			estimate.Kind = "estimate"
			return estimate, err
		}
	}
	cost, err := s.observedImageCost(ctx, call, in)
	if err != nil {
		return estimate, err
	}
	if cost == 0 {
		cost, err = s.catalogueImageCost(ctx, call.Model, size, quality)
		if err != nil {
			return estimate, err
		}
	}
	if cost > 0 {
		estimate.Credits, err = domain.Credits(cost)
		estimate.Kind = "estimate"
	}
	return estimate, err
}

func previewArkAudio(call domain.Call) (domain.MediaCreditEstimate, error) {
	var in domain.MediaInput
	if err := json.Unmarshal(call.Raw, &in); err != nil {
		return domain.MediaCreditEstimate{}, err
	}
	target, _ := in.Params["target_duration_ms"].(float64)
	if target == 0 {
		target = 10000
	}
	for _, reference := range in.References {
		switch reference.Role {
		case "reference_video", "dubbing_video", "separate_audio":
			if reference.DurationMS > 0 {
				target = float64(reference.DurationMS)
			}
		}
	}
	if in.Mode == catalog.ArkAudioSeparate {
		if tracks, ok := in.Params["expected_tracks"].(float64); ok && tracks > 0 {
			target *= tracks
		}
	}
	amount, err := call.Model.Price.Cost(domain.Usage{AudioMode: in.Mode, AudioDurationMS: int64(target)})
	if err != nil {
		return domain.MediaCreditEstimate{}, err
	}
	credits, err := domain.Credits(amount)
	return domain.MediaCreditEstimate{Credits: credits, Kind: "estimate", Basis: "per_second",
		Quantity: strconv.FormatFloat(target/1000, 'f', -1, 64), Variable: true}, err
}

// Use recent, comparable Ark receipts to account for differences between the
// public frame formula and the frames actually billed for fixed text-to-video.
func (s *Store) estimatedVideoUsage(ctx context.Context, call domain.Call) (int64, error) {
	var in domain.MediaInput
	if err := json.Unmarshal(call.Raw, &in); err != nil {
		return 0, err
	}
	if in.Mode != "text2video" || len(in.References) != 0 {
		return call.EstimatedVideoTokens, nil
	}
	var samples []struct{ Usage json.RawMessage }
	q := s.db.WithContext(ctx).Raw(`
SELECT a.receipt->'usage' AS usage
FROM ai.request r JOIN ai.quote q ON q.id=r.id
JOIN ai.attempt a ON a.request_id=r.id
JOIN ai.output o ON o.request_id=r.id AND o.ordinal=1 AND o.state='ready'
WHERE r.model_id=? AND r.release_id IS NOT DISTINCT FROM ? AND r.state='settled' AND a.state='received'
  AND a.contract->>'protocol'='media'
  AND a.contract->'driver_config'->>'adapter_key'='volcengine_ark'
  AND a.receipt->'usage' IS NOT NULL
  AND q.contract->'Raw'->>'mode'='text2video'
  AND q.contract->'Raw'->'params'=?::jsonb
ORDER BY r.created_at DESC LIMIT 21`, call.Model.ID, modelReleaseID(call.Model), string(mustJSON(in.Params))).Scan(&samples)
	if q.Error != nil {
		return 0, fmt.Errorf("read comparable video usage: %w", q.Error)
	}
	tokens := make([]int64, 0, len(samples))
	for _, sample := range samples {
		var usage domain.Usage
		if json.Unmarshal(sample.Usage, &usage) == nil && usage.IsVideoUsage() && usage.Output <= call.Model.MaxOutput {
			tokens = append(tokens, usage.Output)
		}
	}
	if len(tokens) < 3 {
		return call.EstimatedVideoTokens, nil
	}
	slices.Sort(tokens)
	return tokens[len(tokens)/2], nil
}

func (s *Store) previewDrivenVideo(ctx context.Context, call domain.Call) (domain.MediaCreditEstimate, error) {
	estimate := domain.MediaCreditEstimate{Credits: call.Limit, Kind: "maximum", Basis: "per_second", Variable: true}
	var in domain.MediaInput
	if err := json.Unmarshal(call.Raw, &in); err != nil {
		return estimate, err
	}
	for _, ref := range in.References {
		if ref.Role != "driving_audio" && ref.Role != "driving_video" {
			continue
		}
		var facts struct{ DurationMS int64 }
		q := s.db.WithContext(ctx).Raw(`SELECT duration_ms FROM media.media_asset
			WHERE id=? AND project_id=? AND status='ready' AND NOT is_delete AND duration_ms>0`, ref.ID, call.Project).Scan(&facts)
		if q.Error != nil || facts.DurationMS == 0 {
			return estimate, q.Error
		}
		cost, err := call.Model.Price.Cost(domain.Usage{VideoDurationMS: facts.DurationMS})
		if err != nil {
			return estimate, err
		}
		estimate.Credits, err = domain.Credits(cost)
		estimate.Kind = "estimate"
		estimate.Quantity = strconv.FormatFloat(float64(facts.DurationMS)/1000, 'f', -1, 64)
		return estimate, err
	}
	return estimate, nil
}

func (s *Store) observedImageCost(ctx context.Context, call domain.Call, in domain.MediaInput) (int64, error) {
	var recent []struct{ Usage json.RawMessage }
	query := s.db.WithContext(ctx).Raw(`
SELECT COALESCE(e.evidence->'usage',a.receipt->'usage') AS usage
FROM ai.request r JOIN ai.quote q ON q.id=r.id
JOIN ai.attempt a ON a.request_id=r.id
LEFT JOIN ai.reconciliation e ON e.request_id=r.id AND e.attempt_id=a.id
WHERE r.model_id=? AND r.release_id IS NOT DISTINCT FROM ? AND r.state='settled' AND a.state='received'
  AND a.receipt->'usage' IS NOT NULL
  AND q.contract->'Raw'->>'mode'=?
  AND q.contract->'Raw'->>'output_count'=?
  AND COALESCE(q.contract->'Raw'->'params','{}'::jsonb)=?::jsonb
  AND jsonb_array_length(COALESCE(q.contract->'Raw'->'references','[]'::jsonb))=?
ORDER BY r.created_at DESC LIMIT 21`, call.Model.ID, modelReleaseID(call.Model), in.Mode, strconv.Itoa(in.OutputCount), string(mustJSON(in.Params)), len(in.References)).Scan(&recent)
	if query.Error != nil {
		return 0, query.Error
	}
	amounts := make([]int64, 0, len(recent))
	for _, item := range recent {
		var usage domain.Usage
		if json.Unmarshal(item.Usage, &usage) != nil {
			continue
		}
		if cost, err := call.Model.Price.Cost(usage); err == nil && cost > 0 {
			amounts = append(amounts, cost)
		}
	}
	if len(amounts) == 0 {
		return 0, nil
	}
	slices.Sort(amounts)
	return amounts[len(amounts)/2], nil
}

func (s *Store) catalogueImageCost(ctx context.Context, model domain.Model, size, quality string) (int64, error) {
	price := model.Price
	adapter, upstream := "", ""
	if price.Source != nil {
		adapter, upstream = price.Source.Adapter, price.Source.Upstream
	}
	var rows []struct{ Data []byte }
	q := s.db.WithContext(ctx).Raw(`
SELECT p.official_price->'image_estimate_micros' AS data
FROM catalog.model_price_preset p
WHERE p.currency=? AND p.official_price->'image_estimate_micros' IS NOT NULL
  AND (p.adapter_key=? AND p.provider_model_id=? OR (?='' OR ?='') AND EXISTS (
    SELECT 1 FROM ai.route_current r WHERE r.model_id=? AND r.enabled AND r.deleted_at IS NULL
    AND r.document->'driver_config'->>'adapter_key'=p.adapter_key
    AND r.document->>'upstream_model'=p.provider_model_id
  ))`, price.Currency, adapter, upstream, adapter, upstream, model.ID).Scan(&rows)
	if q.Error != nil {
		return 0, q.Error
	}
	var amount int64
	for _, row := range rows {
		var amounts map[string]map[string]int64
		if err := json.Unmarshal(row.Data, &amounts); err != nil {
			return 0, err
		}
		choice := amounts[size][quality]
		if choice == 0 {
			choice = amounts[size][""]
		}
		amount = max(amount, choice)
	}
	if amount == 0 {
		return 0, nil
	}
	return price.EstimateFromSupplierMicros(amount)
}
