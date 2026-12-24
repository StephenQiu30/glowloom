package postgres

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// AccountSelection pins the displayed tariff when one is available.
type AccountSelection struct {
	Key      string `json:"key"`
	Snapshot string `json:"snapshot,omitempty"`
}

// AccountOnboarding binds a selection of model presets to a supplier account.
type AccountOnboarding struct {
	ID       uuid.UUID `json:"id"`
	Name     string    `json:"name"`
	Provider string    `json:"provider"`

	Ticket  string             `json:"ticket" binding:"required"`
	Presets []AccountSelection `json:"presets"`
}

// AccountBinding reports the activation state and route of one selected preset.
type AccountBinding struct {
	Key     string     `json:"key" binding:"required"`
	State   string     `json:"state" binding:"required"`
	RouteID *uuid.UUID `json:"route_id,omitempty"`
}
type accountPreset struct {
	onboardingPreset
	Name          string                     `json:"onboarding_name"`
	LogicalName   string                     `json:"logical_name"`
	Concurrency   int                        `json:"concurrency"`
	RPM           int                        `json:"rpm"`
	Driver        catalog.ProviderConfig     `json:"account_driver"`
	VideoDefaults *domain.ArkQuickOnboarding `json:"account_video_defaults"`
}
type managedAccount struct {
	ID, CredentialID                                        uuid.UUID
	Provider, BaseURL, Name, Fingerprint, QuotaGroup, State string
	ModelGrants                                             platformdb.JSONB
}
type accountProbe func(context.Context, domain.Route, string) ([]string, error)
type storedAccountProbe func(context.Context, domain.Route) ([]string, error)
type accountSeal func(uuid.UUID, uuid.UUID) ([]byte, string, error)

// OnboardAccount publishes the selected subset without performing external I/O.
func (s *Store) OnboardAccount(ctx context.Context, in AccountOnboarding, secret []byte) ([]AccountBinding, error) {
	if in.ID == uuid.Nil || in.Provider == "" || len(in.Presets) == 0 || len(in.Presets) > 100 || len(in.Name) > 120 {
		return nil, domain.ErrInvalid
	}
	proof, err := s.readDiscovery(in, secret)
	if err != nil {
		return nil, err
	}
	results := make([]AccountBinding, len(in.Presets))
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		docs, err := readModelPresetDocuments(tx, "", true)
		if err != nil {
			return err
		}
		presets := make(map[string]accountPreset)
		for _, raw := range docs {
			var p accountPreset
			if err := json.Unmarshal(raw, &p); err != nil {
				return err
			}
			if p.Adapter == in.Provider {
				presets[p.Key] = p
			}
		}
		ordered := make([]int, len(in.Presets))
		seen := map[string]bool{}
		for i, sel := range in.Presets {
			p, ok := presets[sel.Key]
			logical, known := proof.Presets[p.Key]
			if !ok || seen[sel.Key] || p.BaseURL != proof.BaseURL || !known || logical != p.LogicalName {
				return domain.ErrInvalid
			}
			seen[sel.Key] = true
			ordered[i] = i
		}
		// All accounts acquire model alias locks in the same order.
		slices.SortFunc(ordered, func(i, j int) int {
			return strings.Compare(presets[in.Presets[i].Key].Name, presets[in.Presets[j].Key].Name)
		})
		if err := advisoryLock(tx, "ai/account/"+in.ID.String()); err != nil {
			return err
		}
		account, err := openSupplierAccount(tx, in, presets[in.Presets[0].Key], proof)
		if err != nil {
			return err
		}
		var grants []string
		if err := json.Unmarshal(account.ModelGrants, &grants); err != nil {
			return err
		}
		for _, i := range ordered {
			sel := in.Presets[i]
			p := presets[sel.Key]
			result, err := bindAccountPreset(tx, account, p, sel, slices.Contains(grants, p.Upstream))
			if err != nil {
				return err
			}
			results[i] = result
		}
		return nil
	})
	return results, err
}

func openSupplierAccount(tx *gorm.DB, in AccountOnboarding, p accountPreset, proof discoveryEvidence) (managedAccount, error) {
	var a managedAccount
	q := tx.Table("ai.supplier_account AS a").
		Select("a.*,c.state").
		Joins("JOIN ai.credential c ON c.id=a.credential_id").
		Where("a.id=?", in.ID).
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "a", Raw: true}, Options: "FOR SHARE OF c"}).
		Scan(&a)
	if q.Error != nil {
		return a, q.Error
	}
	if q.RowsAffected == 1 {
		if a.State != "active" || a.Provider != p.Adapter || a.BaseURL != p.BaseURL || a.CredentialID != proof.Credential {
			return a, domain.ErrConflict
		}
		a.ModelGrants = platformdb.MarshalJSONB(proof.Grants, "[]")
		return a, tx.Table("ai.supplier_account").
			Where("id=?", a.ID).
			Updates(map[string]any{
				"model_grants": a.ModelGrants,
				"verified_at":  gorm.Expr("clock_timestamp()"),
			}).Error
	}
	if proof.Fingerprint == "" || strings.TrimSpace(in.Name) == "" {
		return a, domain.ErrInvalid
	}
	if err := reserveAccountFingerprint(tx, proof.Fingerprint); err != nil {
		return a, err
	}
	group := "account/" + in.ID.String()
	a = managedAccount{ID: in.ID, Name: strings.TrimSpace(in.Name), Provider: p.Adapter, BaseURL: p.BaseURL, CredentialID: proof.Credential, QuotaGroup: group, ModelGrants: platformdb.MarshalJSONB(proof.Grants, "[]")}
	if err := tx.Table("ai.quota").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"name":                group,
			"concurrency":         p.Concurrency,
			"requests_per_minute": p.RPM,
		}).Error; err != nil {
		return a, err
	}
	cipher, keyID := proof.Sealed, proof.KeyID
	if len(cipher) == 0 || keyID == "" {
		return a, domain.ErrInvalid
	}
	if err := tx.Table("ai.credential").Create(map[string]any{
		"id":          a.CredentialID,
		"supplier_id": a.ID,
		"key_id":      keyID,
		"ciphertext":  cipher,
		"state":       "active",
	}).Error; err != nil {
		return a, err
	}
	return a, tx.Table("ai.supplier_account").Create(map[string]any{
		"id":            a.ID,
		"name":          a.Name,
		"provider":      a.Provider,
		"base_url":      a.BaseURL,
		"credential_id": a.CredentialID,
		"quota_group":   group,
		"fingerprint":   proof.Fingerprint,
		"model_grants":  a.ModelGrants,
	}).Error
}

func (p accountPreset) probeRoute() domain.Route {
	r := domain.Route{Protocol: p.protocols()[0], BaseURL: p.BaseURL, UpstreamModel: p.Upstream}
	if r.Protocol == "media" {
		driver := p.Driver
		driver.Capabilities = []string{strings.TrimSuffix(p.Capability, ".generate")}
		if p.Adapter == "volcengine_ark" && p.Upstream == catalog.VolcengineArkAudioModel {
			driver.TimeoutSeconds = 720
		}
		r.DriverConfig = mustJSON(driver)
	}
	return r
}

func accountFingerprint(provider, baseURL, key string, macKey []byte) (string, error) {
	if len(macKey) != sha256.Size {
		return "", domain.ErrUnavailable
	}
	mac := hmac.New(sha256.New, macKey)
	_, _ = mac.Write([]byte("glowloom/ai-provider-key/v1\x00" + provider + "\x00" + baseURL + "\x00" + key))
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func reserveAccountFingerprint(tx *gorm.DB, fingerprint string) error {
	if err := advisoryLock(tx, "ai/account-key/"+fingerprint); err != nil {
		return err
	}
	var count int64
	if err := tx.Table("ai.supplier_account").Where("fingerprint=?", fingerprint).Limit(1).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return domain.ErrConflict
	}
	return nil
}

// approvedRouteCredential permits an existing custom account to reuse the key of an explicitly selected,
// verified route. Authority, endpoint, protocol, region and quota are checked again at confirmation.
func approvedRouteCredential(tx *gorm.DB, in application.Onboarding) (uuid.UUID, error) {
	r := in.Route
	var result struct{ CredentialID uuid.UUID }
	driver := platformdb.MarshalJSONB(r.DriverConfig, "{}")
	q := tx.Table("ai.route AS r").
		Select("c.id AS credential_id").
		Joins("JOIN ai.onboarding o ON o.id=r.id AND o.state='active'").
		Joins("JOIN ai.credential c ON c.id=r.credential_id AND c.state='active'").
		Where(`r.id=? AND r.enabled AND r.deleted_at IS NULL AND c.supplier_id=? AND r.quota_group=?
 AND r.document->>'base_url'=? AND r.document->>'protocol'=?
 AND r.document->'driver_config'->>'adapter_key' IS NOT DISTINCT FROM (?::jsonb)->>'adapter_key'
 AND r.document->'driver_config'->>'region' IS NOT DISTINCT FROM (?::jsonb)->>'region'`,
			in.CredentialRoute, r.Supplier, r.Group, r.BaseURL, r.Protocol, driver, driver).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "r,c,o", Raw: true}}).
		Scan(&result)
	if q.Error != nil {
		return uuid.Nil, q.Error
	}
	if q.RowsAffected != 1 {
		return uuid.Nil, domain.ErrConflict
	}
	return result.CredentialID, nil
}
