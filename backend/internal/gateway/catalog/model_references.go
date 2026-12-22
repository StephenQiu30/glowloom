package catalog

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// ProviderPresets keeps connection templates in Go. Reviewed models and
// their capabilities come from the versioned upstream catalog.
func (s *Store) ProviderPresets(ctx context.Context) ([]model.ProviderPreset, error) {
	presets := BuiltinPresets()
	for i := range presets {
		p := &presets[i]
		var err error
		p.CuratedModels, err = s.ModelReferences(ctx, DiscoveryRequest{PresetID: p.ID, APIFormat: p.APIFormat, BaseURL: p.DefaultBaseURL}, p.CuratedModels)
		if err != nil {
			return nil, err
		}
	}
	return presets, nil
}

// ModelReferences only enriches the matching official host and exact model ID.
// Reference prices are display metadata. Admission never reads PriceSpec.
func (s *Store) ModelReferences(ctx context.Context, req DiscoveryRequest, models []model.CatalogModel) ([]model.CatalogModel, error) {
	if s == nil || s.db == nil || len(req.Headers) > 0 || req.PresetID != "openai" && req.PresetID != "deepseek" && req.PresetID != "volcengine_ark" {
		return models, nil
	}
	preset, ok := FindPreset(req.PresetID)
	if !ok || req.APIFormat != "" && req.APIFormat != preset.APIFormat {
		return models, nil
	}
	endpoint := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if endpoint == "" {
		endpoint = preset.DefaultBaseURL
	}
	if endpoint != preset.DefaultBaseURL {
		return models, nil
	}
	var rows []struct {
		UpstreamID, DisplayName, Currency, Source              string
		Protocol                                               model.Protocol
		Modes                                                  []byte
		ContextTokens, MaxOutputTokens                         int
		SupportsStream, SupportsTools, SupportsImages, Retired bool
		InputRate, CachedRate, OutputRate                      float64
	}
	// Select the latest dated reference before checking retirement. Older
	// references cannot reappear when the current snapshot reaches its cutoff.
	err := s.db.WithContext(ctx).Raw(`SELECT DISTINCT ON (m.id)
 m.upstream_id,m.display_name,m.protocol,p.payload->'modes' AS modes,pr.context_tokens,pr.max_output_tokens,pr.supports_stream,
 pr.supports_tools,pr.supports_images,t.currency,t.input_rate,t.cached_rate,t.output_rate,
 src.url AS source,coalesce(r.retire_at<=clock_timestamp(),false) OR
 (m.protocol IN ('ark_image','ark_video') AND p.payload->>'lifecycle' IS DISTINCT FROM 'active') AS retired
 FROM catalog.upstream_model m
 JOIN catalog.upstream_revision r ON r.upstream_model_id=m.id
 LEFT JOIN catalog.text_profile pr ON pr.upstream_revision_id=r.id
 LEFT JOIN catalog.media_profile f ON f.upstream_revision_id=r.id
 LEFT JOIN catalog.model_preset p ON p.preset_version_id=f.preset_version_id AND p.model_key=f.model_key
 JOIN catalog.reference_tariff t ON t.upstream_revision_id=r.id
 JOIN catalog.source_evidence src ON src.id=t.source_id
 JOIN catalog.source_evidence doc ON doc.id=r.source_id
 WHERE m.provider=? AND m.base_url=? AND (
   (m.provider='deepseek' AND m.region='cn' AND m.protocol='openai_chat' AND t.service_tier='deepseek_cn_through_2027' AND pr.upstream_revision_id IS NOT NULL) OR
   (m.provider='openai' AND m.region='global' AND m.protocol='openai_chat' AND t.service_tier='standard' AND pr.upstream_revision_id IS NOT NULL) OR
   (m.provider='volcengine_ark' AND m.region='cn-beijing' AND m.protocol IN ('ark_image','ark_video')
    AND t.service_tier='media' AND t.id=f.reference_id AND m.upstream_id=p.payload->>'provider_model_id'
    AND m.protocol='ark_'||split_part(p.payload->>'capability','.',1)))
 ORDER BY m.id,doc.observed_at DESC,src.observed_at DESC,r.retire_at NULLS LAST,r.id,t.id`, req.PresetID, endpoint).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		index := slices.IndexFunc(models, func(m model.CatalogModel) bool { return m.ID == r.UpstreamID })
		if r.Retired {
			if index >= 0 {
				models = append(models[:index], models[index+1:]...)
			}
			continue
		}
		ref := model.CatalogModel{ID: r.UpstreamID, LogicalCode: CanonicalLogicalCode(req.PresetID, r.UpstreamID), DisplayName: r.DisplayName, Icon: preset.Icon, Protocol: r.Protocol, Source: "curated"}
		switch r.Protocol {
		case model.ProtocolOpenAIChat:
			ref.Capability = model.CapabilityChat
			ref.InputModalities = []string{"text"}
			if r.SupportsImages {
				ref.InputModalities = append(ref.InputModalities, "image")
			}
			ref.SupportsStreaming, ref.SupportsTools = r.SupportsStream, r.SupportsTools
			ref.ContextWindow, ref.MaxOutputTokens = r.ContextTokens, r.MaxOutputTokens
			// A single PriceSpec cannot represent both time bands.
			if req.PresetID != "deepseek" {
				ref.PriceReference = &model.PriceSpec{Currency: r.Currency, InputPerMillion: r.InputRate, CachedPerMillion: r.CachedRate, OutputPerMillion: r.OutputRate, ObservedFromSource: r.Source}
			}
		case model.ProtocolArkImage, model.ProtocolArkVideo:
			var modes []string
			if json.Unmarshal(r.Modes, &modes) != nil || len(modes) == 0 {
				return nil, model.ErrInvalid
			}
			ref.Capability = model.CapabilityImage
			if r.Protocol == model.ProtocolArkVideo {
				ref.Capability = model.CapabilityVideo
			}
			// A flat per-image or per-second price cannot represent these
			// profiles. Only the approved release exposes its paired bands.
			ref.CapabilitySpec = map[string]any{"modes": modes}
		default:
			continue
		}
		if index < 0 {
			models = append(models, ref)
			continue
		}
		// A live listing proves discoverability only. It does not create a route,
		// grant permission, set a procurement rate or publish a sale price.
		ref.Source = models[index].Source
		models[index] = ref
	}
	return models, nil
}
