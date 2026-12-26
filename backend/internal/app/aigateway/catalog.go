package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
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
		rows, err := catalogCandidates(tx, in)
		if err != nil {
			return err
		}
		limit := in.Limit
		if limit < 1 {
			limit = 20
		}
		for _, row := range rows {
			m, err := row.model(tx)
			if errors.Is(err, domain.ErrUnavailable) {
				continue
			}
			if err != nil {
				return err
			}
			if len(result.Models) == limit {
				last := result.Models[limit-1]
				result.Next = &catalog.ModelCatalogCursor{Key: last.Key, ID: last.ID}
				break
			}
			result.Models = append(result.Models, projectModel(m, row))
		}
		return nil
	})
	return result, err
}

type catalogCandidate struct {
	ID, ReleaseID, RouteID, CredentialID, ProviderID      uuid.UUID
	Name, DisplayName, Capability, Adapter, UpstreamModel string
	PresetName, PresetAdapter, PresetProvider             string
	Document, ReferenceRoles                              []byte
	Revision                                              int
	ValidFrom                                             time.Time
}

// Candidates are not permission to spend. Every logical release is compiled
// using the same checks as admission before it can be selected or quoted.
func (row catalogCandidate) model(tx *gorm.DB) (domain.Model, error) {
	if row.ReleaseID != uuid.Nil {
		m, _, err := pg.PreviewRelease(tx.Statement.Context, tx, row.ReleaseID)
		return m, err
	}
	var m domain.Model
	if json.Unmarshal(row.Document, &m) != nil || m.Validate() != nil {
		return m, domain.ErrInvalid
	}
	return m, nil
}

// Resolve aliases, editor IDs, defaults and the project picker from one ordered
// projection. A disabled logical product never falls back to a same-name route.
func catalogCandidates(tx *gorm.DB, in catalog.ListModelsInput) ([]catalogCandidate, error) {
	legacy := tx.Session(&gorm.Session{NewDB: true}).
		Table("ai.available_model AS a").
		Select(`a.id, NULL::uuid AS release_id, a.name, a.name AS display_name, a.document, a.capability, a.route_id, a.credential_id,
			a.id AS provider_id, 1 AS revision, to_timestamp(0) AS valid_from,
			r.document->'driver_config'->>'adapter_key' AS adapter, r.document->>'upstream_model' AS upstream_model,
			p.payload->>'display_name' AS preset_name, p.payload->>'adapter_key' AS preset_adapter,
			v.payload->>'name' AS preset_provider, p.payload->'execution'->'limits'->'roles' AS reference_roles,
			a.document->'modes' AS modes`).
		Joins("JOIN ai.route AS r ON r.id = a.route_id").
		Joins(`LEFT JOIN catalog.model_preset AS p ON a.document->>'preset_key' = p.preset_version_id::text || '/' || p.model_key
			AND p.payload->>'capability' = a.capability
			AND (a.document->>'protocol' <> 'media' OR p.payload->>'adapter_key' = r.document->'driver_config'->>'adapter_key')
			AND p.payload->>'provider_model_id' = r.document->>'upstream_model'`).
		Joins("LEFT JOIN catalog.provider_preset_version AS v ON v.id = p.preset_version_id").
		Where("NOT EXISTS (SELECT 1 FROM ai.logical_model l WHERE l.code = a.name AND l.capability IN ('chat', 'image', 'video', 'audio'))")

	logical := tx.Session(&gorm.Session{NewDB: true}).
		Table("ai.logical_model AS m").
		Select(`m.id, l.id AS release_id, m.code AS name, m.name AS display_name, NULL::jsonb AS document,
			CASE WHEN s.mode = 'chat' THEN 'text.generate' ELSE s.mode || '.generate' END AS capability,
			l.route_id, l.credential_id, c.id AS provider_id, rev.version AS revision, t.valid_from,
			c.api_format AS adapter, r.upstream_model_id AS upstream_model,
			p.payload->>'display_name' AS preset_name, c.api_format AS preset_adapter, c.name AS preset_provider,
			p.payload->'execution'->'limits'->'roles' AS reference_roles, to_jsonb(s.approved_modes) AS modes`).
		Joins("JOIN ai.model_release AS l ON l.id = m.current_release_id").
		Joins("JOIN ai.logical_model_revision AS rev ON rev.id = l.revision_id").
		Joins("JOIN ai.mode_spec AS s ON s.id = l.mode_spec_id").
		Joins("JOIN ai.logical_model_route AS r ON r.id = l.route_id").
		Joins("JOIN ai.channel AS c ON c.id = r.channel_id").
		Joins("JOIN ai.tariff_version AS t ON t.id = l.sale_version_id").
		Joins("LEFT JOIN catalog.media_profile AS f ON f.upstream_revision_id = s.upstream_revision_id").
		Joins("LEFT JOIN catalog.model_preset AS p ON p.preset_version_id = f.preset_version_id AND p.model_key = f.model_key").
		Where("m.archived_at IS NULL AND m.enabled")

	q := tx.Table("((?) UNION ALL (?)) AS a", legacy, logical)
	if in.Capability != "" {
		q = q.Where("a.capability = ?", in.Capability)
	}
	if in.Mode != "" {
		q = q.Where("(a.capability = 'text.generate' AND ? = 'text_to_text') OR a.modes @> jsonb_build_array(?::text)", in.Mode, in.Mode)
	}
	if in.ModelKey != "" {
		q = q.Where("a.name = ?", in.ModelKey)
	}
	if in.After != nil {
		q = q.Where("(a.name, a.id) > (?, ?)", in.After.Key, in.After.ID)
	}
	var rows []catalogCandidate
	err := q.Order("a.name, a.id").Scan(&rows).Error
	return rows, err
}

func projectModel(m domain.Model, row catalogCandidate) catalog.ModelCatalogItem {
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
				allowed := slices.DeleteFunc(slices.Clone(p.ForModes), func(mode string) bool { return !slices.Contains(m.Modes, mode) })
				if len(allowed) == 0 {
					continue
				}
				f["for_modes"] = allowed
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
		if m.Price.MediaTariff != nil || m.VideoMetering != nil {
			if m.VideoMetering != nil {
				unit = "per_million_video_tokens"
			} else if m.Price.MediaTariff.Image != nil {
				unit = "per_image"
			}
			price = json.RawMessage(`{"gateway_quote_required":true}`)
		} else {
			amount, _ := m.Price.Cost(domain.Usage{})
			price, _ = json.Marshal(map[string]any{"micros": amount, "gateway_quote_required": true})
		}
	}
	region := catalogdomain.RegionOverseas
	window := m.MaxInput + m.MaxOutput
	priceID := m.ID
	priceVersion := 1
	if m.Release != nil {
		priceID = m.Release.SaleVersionID
		priceVersion = int(m.SaleVersion)
		window = m.Release.ContextTokens
	}
	if row.Adapter == "volcengine_ark" {
		region = catalogdomain.RegionDomestic
	}
	if capability == domain.EmbeddingCapability {
		region = catalogdomain.RegionDomestic
		modes, roles = []string{}, []string{"text"}
		schema = json.RawMessage("[]")
		limits, _ = json.Marshal(map[string]int{"dimensions": domain.EmbeddingDimensions})
		window = m.MaxInput
	}
	// The view requires a published model, an enabled route and an active credential.
	// These modes are selectable under that contract. Supplier trial evidence is recorded separately.
	availability := catalog.ModelAvailability{Available: true, ReleaseID: m.VersionID(), ModelVersionID: m.VersionID(),
		PriceVersionID: priceID, ConfigVersionID: row.RouteID, CredentialID: row.CredentialID,
		ModeAvailability: make([]catalog.ModeAvailability, 0, len(modes)), UnavailableReasons: []string{}}
	for _, mode := range modes {
		availability.ModeAvailability = append(availability.ModeAvailability,
			catalog.ModeAvailability{Mode: mode, Available: true, UnavailableReasons: []string{}})
	}
	item := catalog.ModelCatalogItem{ModelAvailability: availability, ID: m.ID, ReleaseID: m.VersionID(), Key: m.Name, DisplayName: row.DisplayName, Capability: capability, InputRoles: roles, Status: catalogdomain.ModelStatus("active"), ProviderID: row.ProviderID, ProviderName: "AI网关", ProviderAdapterKey: m.Protocol, ProviderRegion: region, ProviderStatus: catalogdomain.ProviderStatus("active"), CredentialPresent: true,
		CurrentVersion: &catalog.ModelCatalogVersion{ID: m.VersionID(), VersionNo: row.Revision, ContextWindow: int(window), Modes: modes, Limits: limits, ParamSchema: schema, SupportsPiTools: m.SupportsPiTools()},
		CurrentPrice:   &catalog.ModelCatalogPrice{ID: priceID, VersionNo: priceVersion, Unit: unit, Rule: price, Currency: "CNY", EffectiveFrom: row.ValidFrom}}

	applyPresetIdentity(&item, row.UpstreamModel, row.PresetName, row.PresetAdapter, row.PresetProvider)
	return item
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
	if name == "" {
		return domain.Model{}, domain.ErrUnavailable
	}
	rows, err := catalogCandidates(tx, catalog.ListModelsInput{ModelKey: name, Capability: capability})
	if err != nil {
		return domain.Model{}, err
	}
	if len(rows) != 1 {
		return domain.Model{}, domain.ErrUnavailable
	}
	return rows[0].model(tx)
}

var _ catalog.ListModelsStore = Catalog{}
