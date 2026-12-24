package postgres

import (
	"reflect"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func bindAccountPreset(tx *gorm.DB, a managedAccount, p accountPreset, sel AccountSelection, granted bool) (AccountBinding, error) {
	result := AccountBinding{Key: p.Key, State: "permission_pending"}
	var prior struct {
		RouteID   uuid.UUID
		Available bool
	}
	q := tx.Table("ai.supplier_binding AS b").
		Select("b.route_id,(r.enabled AND m.enabled AND r.deleted_at IS NULL) AS available").
		Joins("JOIN ai.route r ON r.id=b.route_id").
		Joins("JOIN ai.model m ON m.id=r.model_id").
		Where("b.account_id=? AND b.preset_key=?", a.ID, p.Key).
		Scan(&prior)
	if q.Error != nil {
		return result, q.Error
	}
	if q.RowsAffected > 0 {
		result.RouteID = &prior.RouteID
		result.State = "inactive"
		if prior.Available {
			result.State = "active"
		}
		return result, nil
	}
	if granted {
		state, route, err := publishAccountPreset(tx, a, p, sel.Snapshot)
		if err != nil {
			return result, err
		}
		result.State = state
		result.RouteID = route
	}
	return result, tx.Table("ai.supplier_binding").
		Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "account_id"}, {Name: "preset_key"}},
			DoUpdates: clause.AssignmentColumns([]string{"route_id", "state"}),
		}).
		Create(map[string]any{
			"account_id": a.ID,
			"preset_key": p.Key,
			"route_id":   result.RouteID,
			"state":      result.State,
		}).Error
}

func publishAccountPreset(tx *gorm.DB, a managedAccount, p accountPreset, snapshot string) (string, *uuid.UUID, error) {
	resolution := ""
	if p.Quick != nil {
		resolution = p.Quick.Resolution
	}
	purchase, err := p.price(resolution)
	if err != nil {
		return "configuration_required", nil, nil
	}
	if snapshot != "" && snapshot != purchase.Source.Snapshot {
		return "price_changed", nil, nil
	}
	route := p.probeRoute()
	if route.Protocol == domain.EmbeddingProtocol {
		return "configuration_required", nil, nil
	}
	model, err := p.initialModel(route, purchase)
	if err != nil {
		return "configuration_required", nil, nil
	}
	if p.LogicalName != "" {
		model.Name = p.LogicalName
	}
	if err := lockAlias(tx, model.Name); err != nil {
		return "", nil, err
	}
	live, err := activeModel(tx, model)
	if err != nil {
		return "", nil, err
	}
	if live.ID != uuid.Nil {
		if live.PresetKey != p.Key {
			if p.LogicalName == "" || !samePublishedCapabilities(live, model) {
				return "configuration_required", nil, nil
			}
			var approvedCount int64
			if err := tx.Table("catalog.model_equivalence").
				Where("preset_version_id::text||'/'||model_key=? AND logical_name=?", live.PresetKey, p.LogicalName).
				Limit(1).
				Count(&approvedCount).Error; err != nil {
				return "", nil, err
			}
			if approvedCount == 0 {
				return "configuration_required", nil, nil
			}
		}
		model = live
	}
	route.Supplier, route.Credential, route.Group = a.ID, a.CredentialID, a.QuotaGroup
	route.ID, route.ModelID, route.Purchase = uuid.New(), model.ID, purchase
	var quota struct{ Concurrency, RPM int }
	if err := tx.Table("ai.quota").
		Select("concurrency,requests_per_minute AS rpm").
		Where("name=?", a.QuotaGroup).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&quota).Error; err != nil {
		return "", nil, err
	}
	if p.bindContract(&model, route) != nil || validateRoute(model, route, quota.Concurrency, quota.RPM) != nil || application.ValidateKeyOnlyModel(application.Onboarding{Route: route}, model) != nil {
		return "configuration_required", nil, nil
	}
	bound, err := application.PurchaseBound(model, purchase)
	if err != nil || bound > model.PurchaseCap {
		return "configuration_required", nil, nil
	}
	if live.ID == uuid.Nil {
		if err := tx.Table("ai.model").Create(map[string]any{
			"id":       model.ID,
			"name":     model.Name,
			"document": platformdb.MarshalJSONB(model, "{}"),
			"enabled":  true,
		}).Error; err != nil {
			return "", nil, err
		}
	}
	route.KeyVerification = application.ReadOnlyKeyVerification
	if err := insertRoute(tx, route, nil, "", quota.Concurrency, quota.RPM, true); err != nil {
		return "", nil, err
	}
	return "active", &route.ID, nil
}

func (p accountPreset) initialModel(route domain.Route, price domain.Price) (domain.Model, error) {
	m := domain.Model{ID: uuid.New(), Name: p.Name, Protocol: route.Protocol, PresetKey: p.Key, Price: price}
	switch {
	case p.Video != nil:
		if p.VideoDefaults == nil {
			return m, domain.ErrInvalid
		}
		draft, _, _, err := p.VideoDefaults.SeedanceDraft(p.Key, p.Upstream, *p.Video)
		if err != nil {
			return m, err
		}
		m = draft
		m.Price = price
		m.ID = uuid.New()
	case route.Protocol == "media":
		m.Capability = p.Capability
		m.Modes = p.Modes
		m.MaxInput, m.MaxOutput = 1, 1
		if price.MediaTariff != nil && (price.MediaTariff.ArkAudio != nil || price.MediaTariff.Image != nil) {
			m.OutputPolicy = "provider_success_v1"
		}
	default:
		// Use the same conservative release limits as the individual onboarding form.
		m.MaxInput, m.MaxOutput = 32768, 4096
		m.Stream, m.Tools = application.DirectTextCapabilities(p.Adapter, p.BaseURL, p.Upstream, route.Protocol)
		if price.TextTariff != nil && price.TextTariff.MaxInput > 0 {
			m.MaxInput = min(m.MaxInput, price.TextTariff.MaxInput)
		}
		for _, f := range p.Fields {
			if f.Field == "max_tokens" && f.Max != nil {
				m.MaxOutput = min(m.MaxOutput, int64(*f.Max))
			}
		}
	}
	if err := p.bindContract(&m, route); err != nil {
		return m, err
	}
	var err error
	m.PurchaseCap, err = presetPurchaseBound(m, price)
	if err != nil {
		return m, err
	}
	return m, m.Validate()
}

// The reviewed identity only permits a comparison. A route cannot silently
// change a published contract or downgrade input limits, streaming or tools.
func samePublishedCapabilities(live, candidate domain.Model) bool {
	return live.Protocol == candidate.Protocol && live.Capability == candidate.Capability &&
		live.OutputPolicy == candidate.OutputPolicy && live.MaxInput <= candidate.MaxInput && live.MaxOutput <= candidate.MaxOutput &&
		(!live.Tools || candidate.Tools) && (!live.Stream || candidate.Stream) &&
		reflect.DeepEqual(live.Modes, candidate.Modes) && reflect.DeepEqual(live.Parameters, candidate.Parameters) && reflect.DeepEqual(live.VideoMetering, candidate.VideoMetering)
}
