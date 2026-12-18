package aigateway

import (
	"context"
	"encoding/json"
	"sort"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Catalog projects the new immutable model contracts for existing presentation consumers.
// Pinned public presets supply input metadata. Access and pricing come from the gateway.
type Catalog struct {
	DB     *gorm.DB
	Worker bool
}

// ListModelsForProject lists enabled products admitted to the current project.
func (c Catalog) ListModelsForProject(ctx context.Context, a identity.Principal, in catalog.ListModelsInput) (catalog.ModelCatalogPage, error) {
	result := catalog.ModelCatalogPage{Models: []catalog.ModelCatalogItem{}}
	err := c.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if c.Worker {
			if _, err := scopewire.ProvideScopeAccess(tx).Resolve(ctx, a.ID, a.ScopeID, false); err != nil {
				return err
			}
			if err := readableProjectScope(ctx, tx, a.OrgID, a.ScopeID, in.ProjectID); err != nil {
				return err
			}
		} else if err := ReadAuthority(ctx, tx, a, a.ScopeID, in.ProjectID, false); err != nil {
			return err
		}
		query := `SELECT a.document,a.capability,a.route_id,a.credential_id,
			r.document->'driver_config'->>'adapter_key' AS adapter,r.document->>'upstream_model' AS upstream_model,
			p.payload->>'display_name' AS preset_name, p.payload->>'adapter_key' AS preset_adapter,
			v.payload->>'name' AS preset_provider,
			p.payload->'execution'->'limits'->'roles' AS reference_roles
			FROM ai.available_model a JOIN ai.route r ON r.id=a.route_id
			LEFT JOIN catalog.model_preset p ON a.document->>'preset_key'=p.preset_version_id::text || '/' || p.model_key
			 AND p.payload->>'capability'=a.capability
			 AND (a.document->>'protocol'<>'media' OR p.payload->>'adapter_key'=r.document->'driver_config'->>'adapter_key')
			 AND p.payload->>'provider_model_id'=r.document->>'upstream_model'
			LEFT JOIN catalog.provider_preset_version v ON v.id=p.preset_version_id
			WHERE true`
		args := []any{}
		if in.Capability != "" {
			query += " AND a.capability=?"
			args = append(args, in.Capability)
		}
		if in.Mode != "" {
			query += " AND (a.capability='text.generate' AND ?='text_to_text' OR a.document->>'protocol'='media' AND a.document->'modes' @> jsonb_build_array(?::text))"
			args = append(args, in.Mode, in.Mode)
		}
		if in.ModelKey != "" {
			query += " AND a.name=?"
			args = append(args, in.ModelKey)
		}
		if in.After != nil {
			query += " AND (a.name,a.id)>(?,?)"
			args = append(args, in.After.Key, in.After.ID)
		}
		limit := in.Limit
		if limit < 1 {
			limit = 20
		}
		query += " ORDER BY a.name,a.id LIMIT ?"
		args = append(args, limit+1)
		var rows []struct {
			PresetName, PresetAdapter, PresetProvider string
			Document, ReferenceRoles                  []byte
			Capability, Adapter, UpstreamModel        string
			RouteID, CredentialID                     uuid.UUID
		}
		if err := tx.Raw(query, args...).Scan(&rows).Error; err != nil {
			return err
		}
		for i, row := range rows {
			if i == limit {
				last := result.Models[i-1]
				result.Next = &catalog.ModelCatalogCursor{Key: last.Key, ID: last.ID}
				break
			}
			var m domain.Model
			if json.Unmarshal(row.Document, &m) != nil || m.Validate() != nil {
				return domain.ErrInvalid
			}
			capability := row.Capability
			modes := []string{"text_to_text"}
			roles := []string{"prompt"}
			limits := json.RawMessage(`{"max_outputs":1}`)
			if m.Protocol == "media" {
				modes = m.Modes
				roles, limits = catalogMediaReferences(m, row.Adapter, row.UpstreamModel, row.ReferenceRoles)
			}
			schema, _ := json.Marshal([]map[string]any{{"field": "max_tokens", "label": "最大输出", "type": "integer", "component": "input", "min": 1, "max": m.MaxOutput, "default": min(int64(8192), m.MaxOutput)}})
			if m.Protocol == "media" {
				fields := []map[string]any{}
				names := []string{}
				for name := range m.Parameters {
					names = append(names, name)
				}
				sort.Strings(names)
				for _, name := range names {
					p := m.Parameters[name]
					f := map[string]any{"field": name, "label": name, "type": p.Type, "component": "input"}
					if len(p.ForModes) > 0 {
						f["for_modes"] = p.ForModes
					}
					if p.Type == "boolean" {
						f["component"] = "switch"
						switch name {
						case "generate_audio":
							f["label"] = "生成声音"
						case "watermark":
							f["label"] = "视频水印"
						}
					}
					if p.Min != nil {
						f["min"] = *p.Min
					}
					if p.Max != nil {
						f["max"] = *p.Max
					}
					if p.Default != nil {
						f["default"] = p.Default
					}
					if len(p.Enum) > 0 {
						f["enum"] = p.Enum
						f["component"] = "select"
					}
					fields = append(fields, f)
				}
				schema, _ = json.Marshal(fields)
			}
			// This display price is not accepted for charging. All actual quotes come
			// from the new money contract and are frozen in ai.request.
			input, _ := m.Price.UpperCost(1000, 0)
			output, _ := m.Price.UpperCost(0, 1000)
			price, _ := json.Marshal(map[string]any{"input_micros_per_1k": input, "output_micros_per_1k": output, "gateway_quote_required": true})
			unit := "per_1k_tokens"
			if m.Protocol == "media" {
				unit = "per_request"
				if m.Price.MediaTariff != nil {
					price = json.RawMessage(`{"gateway_quote_required":true}`)
				} else {
					amount, _ := m.Price.Cost(domain.Usage{})
					price, _ = json.Marshal(map[string]any{"micros": amount, "gateway_quote_required": true})
				}
			}
			region := catalogdomain.RegionOverseas
			window := m.MaxInput + m.MaxOutput
			if capability == domain.EmbeddingCapability {
				region = catalogdomain.RegionDomestic
				modes, roles = []string{}, []string{"text"}
				schema = json.RawMessage("[]")
				limits, _ = json.Marshal(map[string]int{"dimensions": domain.EmbeddingDimensions})
				window = m.MaxInput
			}
			// The view requires a published model, an enabled route and an active credential.
			// These modes are selectable under that contract. Supplier trial evidence is recorded separately.
			availability := catalog.ModelAvailability{Available: true, ReleaseID: m.ID, ModelVersionID: m.ID,
				PriceVersionID: m.ID, ConfigVersionID: row.RouteID, CredentialID: row.CredentialID,
				ModeAvailability: make([]catalog.ModeAvailability, 0, len(modes)), UnavailableReasons: []string{}}
			for _, mode := range modes {
				availability.ModeAvailability = append(availability.ModeAvailability,
					catalog.ModeAvailability{Mode: mode, Available: true, UnavailableReasons: []string{}})
			}
			item := catalog.ModelCatalogItem{ModelAvailability: availability, ID: m.ID, ReleaseID: m.ID, Key: m.Name, DisplayName: m.Name, Capability: capability, InputRoles: roles, Status: catalogdomain.ModelStatus("active"), ProviderID: m.ID, ProviderName: "AI网关", ProviderAdapterKey: m.Protocol, ProviderRegion: region, ProviderStatus: catalogdomain.ProviderStatus("active"), CredentialPresent: true,
				CurrentVersion: &catalog.ModelCatalogVersion{ID: m.ID, VersionNo: 1, ContextWindow: int(window), Modes: modes, Limits: limits, ParamSchema: schema},
				CurrentPrice:   &catalog.ModelCatalogPrice{ID: m.ID, VersionNo: 1, Unit: unit, Rule: price, Currency: "CNY", EffectiveFrom: time.Unix(0, 0)}}

			applyPresetIdentity(&item, row.UpstreamModel, row.PresetName, row.PresetAdapter, row.PresetProvider)
			result.Models = append(result.Models, item)
		}
		// Also project unified BeefTV-aligned ai.logical_model entries so newly added
		// channels/models immediately appear in creator pickers without legacy onboarding.
		seenKeys := make(map[string]bool, len(result.Models))
		for _, m := range result.Models {
			seenKeys[m.Key] = true
		}
		var lmRows []struct {
			ID           uuid.UUID
			Code         string
			Name         string
			Icon         string
			Capability   string
			ChannelID    uuid.UUID
			ChannelName  string
			ChannelIcon  string
			RouteID      uuid.UUID
			CredentialID uuid.UUID
		}
		lmErr := tx.Raw(`
			SELECT m.id, m.code, m.name, m.icon, m.capability,
			       ch.id AS channel_id, ch.name AS channel_name, ch.preset_id AS channel_icon,
			       r.id AS route_id, cr.id AS credential_id
			FROM ai.logical_model m
			JOIN LATERAL (
				SELECT rt.id, rt.channel_id
				FROM ai.logical_model_route rt
				JOIN ai.channel c ON c.id = rt.channel_id AND c.enabled = true AND c.deleted_at IS NULL
				WHERE rt.revision_id = m.active_revision_id AND rt.enabled = true AND rt.upstream_delisted = false
				ORDER BY rt.priority ASC, rt.weight DESC LIMIT 1
			) r ON true
			JOIN ai.channel ch ON ch.id = r.channel_id
			JOIN LATERAL (
				SELECT id FROM ai.channel_credential
				WHERE channel_id = ch.id AND state = 'active'
				ORDER BY weight DESC, created_at ASC LIMIT 1
			) cr ON true
			WHERE m.archived_at IS NULL AND m.enabled = true
			ORDER BY m.sort_order ASC, m.code ASC
		`).Scan(&lmRows).Error
		if lmErr == nil {
			for _, lm := range lmRows {
				if seenKeys[lm.Code] {
					continue
				}
				capStr := mapUnifiedCapability(lm.Capability)
				if in.Capability != "" && capStr != in.Capability {
					continue
				}
				if in.ModelKey != "" && lm.Code != in.ModelKey {
					continue
				}
				modes := defaultModesForUnifiedCap(capStr)
				if in.Mode != "" {
					matched := false
					for _, md := range modes {
						if md == in.Mode {
							matched = true
							break
						}
					}
					if !matched {
						continue
					}
				}
				avail := catalog.ModelAvailability{
					Available:          true,
					ReleaseID:          lm.ID,
					ModelVersionID:     lm.ID,
					PriceVersionID:     lm.ID,
					ConfigVersionID:    lm.RouteID,
					CredentialID:       lm.CredentialID,
					ModeAvailability:   make([]catalog.ModeAvailability, 0, len(modes)),
					UnavailableReasons: []string{},
				}
				for _, md := range modes {
					avail.ModeAvailability = append(avail.ModeAvailability, catalog.ModeAvailability{Mode: md, Available: true, UnavailableReasons: []string{}})
				}
				result.Models = append(result.Models, catalog.ModelCatalogItem{
					ModelAvailability:  avail,
					ID:                 lm.ID,
					ReleaseID:          lm.ID,
					Key:                lm.Code,
					DisplayName:        lm.Name,
					Capability:         capStr,
					InputRoles:         []string{"prompt"},
					Status:             catalogdomain.ModelStatus("active"),
					ProviderID:         lm.ChannelID,
					ProviderName:       lm.ChannelName,
					ProviderAdapterKey: lm.ChannelIcon,
					ProviderRegion:     catalogdomain.RegionOverseas,
					ProviderStatus:     catalogdomain.ProviderStatus("active"),
					CredentialPresent:  true,
					CurrentVersion: &catalog.ModelCatalogVersion{
						ID:            lm.ID,
						VersionNo:     1,
						ContextWindow: 128000,
						Modes:         modes,
						Limits:        json.RawMessage(`{"max_outputs":1}`),
						ParamSchema:   json.RawMessage(`[]`),
					},
					CurrentPrice: &catalog.ModelCatalogPrice{
						ID:            lm.ID,
						VersionNo:     1,
						Unit:          "per_1k_tokens",
						Rule:          json.RawMessage(`{"gateway_quote_required":false}`),
						Currency:      "CNY",
						EffectiveFrom: time.Unix(0, 0),
					},
				})
				seenKeys[lm.Code] = true
			}
		}
		return nil
	})
	return result, err
}

func mapUnifiedCapability(c string) string {
	switch c {
	case "image":
		return "image.generate"
	case "video":
		return "video.generate"
	case "audio":
		return "audio.generate"
	case "embedding":
		return domain.EmbeddingCapability
	default:
		return "text.generate"
	}
}

func defaultModesForUnifiedCap(capStr string) []string {
	switch capStr {
	case "image.generate":
		return []string{"text2image", "image2image"}
	case "video.generate":
		return []string{"text2video", "image2video"}
	case "audio.generate":
		return []string{"text2audio"}
	case domain.EmbeddingCapability:
		return []string{}
	default:
		return []string{"text_to_text"}
	}
}

// Preserve published aliases and routing keys. Only replace an upstream ID shown verbatim.
func applyPresetIdentity(item *catalog.ModelCatalogItem, upstream, name, adapter, provider string) {
	if name != "" && item.DisplayName == upstream {
		item.DisplayName = name
	}
	if adapter != "" && provider != "" {
		item.ProviderAdapterKey, item.ProviderName = adapter, provider
	}
}

// readAvailableModel resolves a saved name only when its capability has one selectable version.
func readAvailableModel(tx *gorm.DB, name, capability string) (domain.Model, error) {
	var model domain.Model
	var rows []struct{ Document []byte }
	if err := tx.Raw("SELECT document FROM ai.available_model WHERE name=? AND capability=? LIMIT 2", name, capability).Scan(&rows).Error; err != nil {
		return model, err
	}
	if len(rows) != 1 || json.Unmarshal(rows[0].Document, &model) != nil {
		return model, domain.ErrUnavailable
	}
	if err := model.Validate(); err != nil {
		return model, err
	}
	return model, nil
}

var _ catalog.ListModelsStore = Catalog{}
