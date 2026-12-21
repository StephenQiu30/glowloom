package catalog

import (
	"context"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// ProviderPresets keeps connection templates in Go. Reviewed text models,
// including their official reference rates, come only from the catalog.
func (s *Store) ProviderPresets(ctx context.Context) ([]model.ProviderPreset, error) {
	presets := BuiltinPresets()
	for i := range presets {
		p := &presets[i]
		var err error
		p.CuratedModels, err = s.TextReferences(ctx, DiscoveryRequest{PresetID: p.ID, APIFormat: p.APIFormat, BaseURL: p.DefaultBaseURL}, p.CuratedModels)
		if err != nil {
			return nil, err
		}
	}
	return presets, nil
}

// TextReferences only enriches the matching official host and exact model ID.
// Reference prices are display metadata. Admission never reads PriceSpec.
func (s *Store) TextReferences(ctx context.Context, req DiscoveryRequest, models []model.CatalogModel) ([]model.CatalogModel, error) {
	if s == nil || s.db == nil || req.PresetID != "openai" || (req.APIFormat != "" && req.APIFormat != model.APIFormatOpenAI) {
		return models, nil
	}
	preset, ok := FindPreset(req.PresetID)
	if !ok {
		return models, nil
	}
	endpoint := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if endpoint == "" {
		endpoint = preset.DefaultBaseURL
	}
	if endpoint != preset.DefaultBaseURL || len(req.Headers) > 0 {
		return models, nil
	}
	var rows []struct {
		UpstreamID, DisplayName, Currency, Source              string
		ContextTokens, MaxOutputTokens                         int
		SupportsStream, SupportsTools, SupportsImages, Retired bool
		InputRate, CachedRate, OutputRate                      float64
	}
	// Select the latest dated reference before checking retirement. Older
	// references cannot reappear when the current snapshot reaches its cutoff.
	err := s.db.WithContext(ctx).Raw(`SELECT DISTINCT ON (m.id)
 m.upstream_id,m.display_name,pr.context_tokens,pr.max_output_tokens,pr.supports_stream,
 pr.supports_tools,pr.supports_images,t.currency,t.input_rate,t.cached_rate,t.output_rate,
 src.url AS source,coalesce(r.retire_at<=clock_timestamp(),false) AS retired
 FROM catalog.upstream_model m
 JOIN catalog.upstream_revision r ON r.upstream_model_id=m.id
 JOIN catalog.text_profile pr ON pr.upstream_revision_id=r.id
 JOIN catalog.reference_tariff t ON t.upstream_revision_id=r.id AND t.service_tier='standard'
 JOIN catalog.source_evidence src ON src.id=t.source_id
 JOIN catalog.source_evidence doc ON doc.id=r.source_id
 WHERE m.provider=? AND m.base_url=? AND m.region='global' AND m.protocol='openai_chat'
 ORDER BY m.id,doc.observed_at DESC,src.observed_at DESC,r.retire_at NULLS LAST,r.id,t.id`, req.PresetID, endpoint).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		index := -1
		for i := range models {
			if models[i].ID == r.UpstreamID {
				index = i
				break
			}
		}
		if r.Retired {
			if index >= 0 {
				models = append(models[:index], models[index+1:]...)
			}
			continue
		}
		modalities := []string{"text"}
		if r.SupportsImages {
			modalities = append(modalities, "image")
		}
		ref := model.CatalogModel{ID: r.UpstreamID, LogicalCode: CanonicalLogicalCode(req.PresetID, r.UpstreamID), DisplayName: r.DisplayName,
			Icon: preset.Icon, Capability: model.CapabilityChat, Protocol: model.ProtocolOpenAIChat, Source: "curated",
			InputModalities: modalities, SupportsStreaming: r.SupportsStream, SupportsTools: r.SupportsTools,
			ContextWindow: r.ContextTokens, MaxOutputTokens: r.MaxOutputTokens,
			PriceReference: &model.PriceSpec{Currency: r.Currency, InputPerMillion: r.InputRate, CachedPerMillion: r.CachedRate, OutputPerMillion: r.OutputRate, ObservedFromSource: r.Source}}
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
