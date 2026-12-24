package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"net/url"
	"slices"
	"strings"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// PublishModel adds an immutable version and atomically replaces its live alias.
func (s *Store) PublishModel(ctx context.Context, m domain.Model) error {
	if m.Release != nil || m.SaleVersion != 0 || m.Validate() != nil {
		return domain.ErrInvalid
	}
	raw, _ := json.Marshal(m)
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		// Serializes initial publication and replacement for the same alias.
		if err := advisoryLock(tx, "ai-model/"+m.Name); err != nil {
			return err
		}
		var prior struct{ Document platformdb.JSONB }
		r := tx.Table("ai.model").Select("document").Where("id=?", m.ID).Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected > 0 {
			if domain.Digest(prior.Document) != domain.Digest(raw) {
				var original domain.Model
				if json.Unmarshal(prior.Document, &original) != nil || domain.Digest(mustJSON(original)) != domain.Digest(raw) {
					return domain.ErrConflict
				}
			}
			return nil
		}
		if err := tx.Table("ai.model").
			Where("name=? AND document->>'protocol'=? AND enabled", m.Name, m.Protocol).
			Update("enabled", false).Error; err != nil {
			return err
		}
		return tx.Table("ai.model").Create(map[string]any{
			"id":       m.ID,
			"name":     m.Name,
			"document": platformdb.JSONB(raw),
			"enabled":  true,
		}).Error
	})
}

// PublishRoute imports an already accepted route. Administrator onboarding uses the staged path.
func (s *Store) PublishRoute(ctx context.Context, route domain.Route, ciphertext []byte, keyID string, concurrency, rpm int) error {
	if keyID == "" {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var m struct{ Document platformdb.JSONB }
		r := tx.Table("ai.model").
			Select("document").
			Where("id=? AND enabled", route.ModelID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&m)
		if r.Error != nil {
			return r.Error
		}
		var model domain.Model
		if r.RowsAffected != 1 || json.Unmarshal(m.Document, &model) != nil {
			return domain.ErrInvalid
		}
		if err := validateRoute(model, route, concurrency, rpm); err != nil {
			return err
		}
		return insertRoute(tx, route, ciphertext, keyID, concurrency, rpm, true)
	})
}

func validateRoute(model domain.Model, route domain.Route, concurrency, rpm int) error {
	if model.Protocol != route.Protocol || route.KeyID != "" || route.KeyVerification != "" || route.PurchaseVersion != 0 || (route.Protocol != "media" && len(route.DriverConfig) != 0) {
		return domain.ErrInvalid
	}
	u, err := url.Parse(route.BaseURL)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(route.BaseURL, "\r\n\\") || route.ID == uuid.Nil || route.ModelID == uuid.Nil || route.Supplier == uuid.Nil || route.Credential == uuid.Nil || route.Group == "" || len(route.Group) > 160 || route.UpstreamModel == "" || !domain.Protocol(route.Protocol) || route.Purchase.Validate() != nil || !route.AcceptsTextTariffRoute() || route.Priority < 0 || concurrency < 1 || concurrency > 1000 || rpm < 1 {
		return domain.ErrInvalid
	}
	if route.Protocol == domain.EmbeddingProtocol && (route.BaseURL != domain.EmbeddingBaseURL || route.UpstreamModel != domain.EmbeddingModel || route.Purchase.Input <= 0 || route.Purchase.Request != 0 || route.Purchase.Output != 0 || route.Purchase.CacheRead != 0 || route.Purchase.CacheWrite != 0) {
		return domain.ErrInvalid
	}
	if route.Purchase.ExplicitFree {
		return domain.ErrInvalid
	}
	if route.Protocol == "media" {
		var config catalog.ProviderConfig
		if decodeRouteDriver(route.DriverConfig, &config) != nil || config.Validate() != nil || config.BaseURL != route.BaseURL || !slices.Contains(config.Capabilities, strings.TrimSuffix(model.Capability, ".generate")) || !model.AcceptsMediaPrice(route.Purchase) ||
			model.VideoMetering != nil && config.AdapterKey != "volcengine_ark" || model.Price.MediaTariff != nil && !model.Price.MediaTariff.MatchesAdapter(config.AdapterKey) {
			return domain.ErrInvalid
		}
		if model.Capability == "audio.generate" && slices.Contains(model.Modes, "text2audio") && config.AdapterKey != "volcengine_speech" &&
			(model.Price.MediaTariff == nil || model.Price.MediaTariff.ArkAudio == nil) {
			return domain.ErrInvalid
		}
		if meter := model.VideoMetering; meter != nil {
			limits := catalog.SeedanceReferences(route.UpstreamModel)
			if meter.AdaptiveInputs != catalog.UsesAdaptiveSeedanceGeometry(route.UpstreamModel) ||
				limits.Image > 0 && (meter.References == nil || *meter.References != limits) {
				return domain.ErrInvalid
			}
		}
		if config.AdapterKey == "volcengine_ark" && catalog.UsesAdaptiveSeedanceGeometry(route.UpstreamModel) && model.VideoMetering == nil {
			return domain.ErrInvalid
		}
		for name := range model.Parameters {
			if !slices.Contains(config.ParameterFields(model.Capability), name) {
				return domain.ErrInvalid
			}
		}
	}
	return nil
}

func decodeRouteDriver(raw json.RawMessage, out *catalog.ProviderConfig) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	return decoder.Decode(out)
}

func insertRoute(tx *gorm.DB, route domain.Route, ciphertext []byte, keyID string, concurrency, rpm int, enabled bool) error {
	if err := tx.Table("ai.quota").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"name":                route.Group,
			"concurrency":         concurrency,
			"requests_per_minute": rpm,
		}).Error; err != nil {
		return err
	}
	if err := advisoryLock(tx, "ai-credential/"+route.Credential.String()); err != nil {
		return err
	}
	var other int64
	if err := tx.Table("ai.route").
		Where("credential_id=? AND quota_group<>?", route.Credential, route.Group).
		Count(&other).Error; err != nil {
		return err
	}
	if other > 0 {
		return domain.ErrConflict
	}
	var count int
	r := tx.Table("ai.quota").
		Select("1").
		Where("name=? AND concurrency=? AND requests_per_minute=?", route.Group, concurrency, rpm).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&count)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	if len(ciphertext) == 0 {
		var prior struct {
			Ciphertext []byte
			KeyID      string
		}
		if err := tx.Table("ai.credential").
			Select("ciphertext,key_id").
			Where("id=? AND supplier_id=?", route.Credential, route.Supplier).
			Scan(&prior).Error; err != nil {
			return err
		}
		ciphertext = prior.Ciphertext
		keyID = prior.KeyID
		if len(ciphertext) == 0 {
			return domain.ErrInvalid
		}
	}
	if err := tx.Table("ai.credential").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"id":          route.Credential,
			"supplier_id": route.Supplier,
			"key_id":      keyID,
			"ciphertext":  ciphertext,
			"state":       "active",
		}).Error; err != nil {
		return err
	}
	var existing struct {
		SupplierID uuid.UUID
		KeyID      string
		Ciphertext []byte
	}
	if err := tx.Table("ai.credential").
		Select("supplier_id,key_id,ciphertext").
		Where("id=?", route.Credential).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&existing).Error; err != nil {
		return err
	}
	if existing.SupplierID != route.Supplier || existing.KeyID != keyID || !bytes.Equal(existing.Ciphertext, ciphertext) {
		return domain.ErrConflict
	}
	if enabled {
		if err := tx.Table("ai.route").
			Where("model_id=? AND credential_id=? AND enabled", route.ModelID, route.Credential).
			Update("enabled", false).Error; err != nil {
			return err
		}
	}
	var retired int64
	if err := tx.Table("ai.onboarding").
		Where("id=? AND deleted_at IS NOT NULL", route.ID).
		Limit(1).
		Count(&retired).Error; err != nil {
		return err
	}
	if retired > 0 {
		return domain.ErrConflict
	}
	r = tx.Table("ai.route").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"id":            route.ID,
			"model_id":      route.ModelID,
			"credential_id": route.Credential,
			"quota_group":   route.Group,
			"priority":      route.Priority,
			"document":      platformdb.MarshalJSONB(route, "{}"),
			"enabled":       enabled,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}

// CredentialState stops new dispatches immediately and preserves original identity.
func (s *Store) CredentialState(ctx context.Context, id uuid.UUID, state string) error {
	if state != "active" && state != "draining" && state != "revoked" {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		r := tx.Table("ai.credential").Where("id=? AND state<>'revoked'", id).Update("state", state)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrConflict
		}
		return nil
	})
}

// Wallet reports the authoritative projection and its immutable event proof.
func (s *Store) Wallet(ctx context.Context, scope uuid.UUID) (map[string]any, error) {
	result := map[string]any{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		var a struct{ Available, Held, Version int64 }
		if err := tx.Table("ai.account").
			Select("available,held,version").
			Where("scope_id=?", scope).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&a).Error; err != nil {
			return err
		}
		var events []struct {
			ID                                    uuid.UUID
			RequestID                             *uuid.UUID
			Kind                                  string
			AvailableDelta, HeldDelta, SpentDelta int64
		}
		allowed, err := CanReadLedger(tx, scope, s.actor.ID)
		if err != nil {
			return err
		}
		if allowed {
			if err := tx.Table("ai.money_event").
				Select("id,request_id,kind,available_delta,held_delta,spent_delta").
				Where("scope_id=?", scope).
				Order("created_at,id").
				Limit(100).
				Scan(&events).Error; err != nil {
				return err
			}
		}
		a.Available, err = spendable(tx, scope, s.actor.ID, a.Available, 0)
		if err != nil {
			return err
		}
		if !allowed {
			member, _, err := ReadMemberCredit(tx, scope, s.actor.ID)
			if err != nil {
				return err
			}
			a.Held = member.Held
		}
		result["history_available"] = allowed
		result["available"] = a.Available
		result["held"] = a.Held
		result["version"] = a.Version
		result["events"] = events
		return nil
	})
	return result, err
}

// Bills joins every new request to its single hold, independently of submission origin.
func (s *Store) Bills(ctx context.Context, scope uuid.UUID) ([]domain.Record, error) {
	var result []domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, false); err != nil {
			return err
		}
		var ids []uuid.UUID
		allowed, err := CanReadLedger(tx, scope, s.actor.ID)
		if err != nil {
			return err
		}
		q := tx.Table("ai.request").
			Select("id").
			Where("scope_id=? AND EXISTS(SELECT 1 FROM ai.hold WHERE request_id=ai.request.id)", scope)
		if !allowed {
			q = q.Where("actor_id=?", s.actor.ID)
		}
		if err := q.Order("created_at DESC,id DESC").Limit(100).Scan(&ids).Error; err != nil {
			return err
		}
		for _, id := range ids {
			record, err := scanRecord(tx, id)
			if err != nil {
				return err
			}
			result = append(result, record)
		}
		return nil
	})
	return result, err
}
