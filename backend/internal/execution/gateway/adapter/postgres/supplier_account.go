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

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// AccountSelection pins the displayed tariff when one is available.
type AccountSelection struct {
	Key      string `json:"key"`
	Snapshot string `json:"snapshot,omitempty"`
}

// AccountOnboarding binds a selection of model presets to a supplier account.
type AccountOnboarding struct {
	ID         uuid.UUID          `json:"id"`
	Name       string             `json:"name"`
	Provider   string             `json:"provider"`
	QuotaGroup string             `json:"quota_group,omitempty"`
	Presets    []AccountSelection `json:"presets"`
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
	Concurrency   int                        `json:"concurrency"`
	RPM           int                        `json:"rpm"`
	Driver        catalog.ProviderConfig     `json:"account_driver"`
	VideoDefaults *domain.ArkQuickOnboarding `json:"account_video_defaults"`
}
type managedAccount struct {
	ID, CredentialID                                        uuid.UUID
	Provider, BaseURL, Name, Fingerprint, QuotaGroup, State string
	ModelGrants                                             []byte
}
type accountProbe func(context.Context, domain.Route, string) ([]string, error)
type storedAccountProbe func(context.Context, domain.Route) ([]string, error)
type accountSeal func(uuid.UUID, uuid.UUID) ([]byte, string, error)

// OnboardAccount authenticates once, freezes model-specific evidence and publishes each qualified binding.
func (s *Store) OnboardAccount(ctx context.Context, in AccountOnboarding, key string, macKey []byte, discover accountProbe, seal accountSeal, saved storedAccountProbe) ([]AccountBinding, error) {
	if in.ID == uuid.Nil || in.Provider == "" || len(in.Presets) == 0 || len(in.Presets) > 100 || len(in.Name) > 120 || len(in.QuotaGroup) > 160 || len(key) > 8192 || strings.ContainsAny(key, "\x00\r\n") || strings.TrimSpace(key) != key {
		return nil, domain.ErrInvalid
	}
	results := make([]AccountBinding, len(in.Presets))
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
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
			if !ok || seen[sel.Key] || p.BaseURL != presets[in.Presets[0].Key].BaseURL {
				return domain.ErrInvalid
			}
			seen[sel.Key] = true
			ordered[i] = i
		}
		// All accounts acquire model alias locks in the same order.
		slices.SortFunc(ordered, func(i, j int) int {
			return strings.Compare(presets[in.Presets[i].Key].Name, presets[in.Presets[j].Key].Name)
		})
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai/account/"+in.ID.String()).Error; err != nil {
			return err
		}
		account, err := s.openSupplierAccount(ctx, tx, in, presets[in.Presets[0].Key], key, macKey, discover, seal, saved)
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

func (s *Store) openSupplierAccount(ctx context.Context, tx *gorm.DB, in AccountOnboarding, p accountPreset, key string, macKey []byte, discover accountProbe, seal accountSeal, saved storedAccountProbe) (managedAccount, error) {
	var a managedAccount
	q := tx.Raw(`SELECT a.*,c.state FROM ai.supplier_account a JOIN ai.credential c ON c.id=a.credential_id WHERE a.id=? FOR UPDATE OF a FOR SHARE OF c`, in.ID).Scan(&a)
	if q.Error != nil {
		return a, q.Error
	}
	var fingerprint string
	if key != "" {
		var err error
		fingerprint, err = accountFingerprint(p.Adapter, p.BaseURL, key, macKey)
		if err != nil {
			return a, err
		}
	}
	if q.RowsAffected == 1 {
		if a.State != "active" || a.Provider != p.Adapter || a.BaseURL != p.BaseURL || key != "" && fingerprint != a.Fingerprint || in.QuotaGroup != "" && in.QuotaGroup != a.QuotaGroup {
			return a, domain.ErrConflict
		}
		// Replays read their persisted results. New and pending selections may need fresh grants.
		var published int
		keys := make([]string, len(in.Presets))
		for i, sel := range in.Presets {
			keys[i] = sel.Key
		}
		if err := tx.Raw("SELECT count(*) FROM ai.supplier_binding WHERE account_id=? AND preset_key IN ? AND route_id IS NOT NULL", a.ID, keys).Row().Scan(&published); err != nil {
			return a, err
		}
		if published < len(keys) {
			var grants []string
			var err error
			route := p.probeRoute()
			switch {
			case key != "" && discover != nil:
				grants, err = discover(ctx, route, key)
			case saved != nil:
				route.Supplier = a.ID
				route.Credential = a.CredentialID
				if err := tx.Raw("SELECT key_id,ciphertext FROM ai.credential WHERE id=? AND state='active'", a.CredentialID).Row().Scan(&route.KeyID, &route.Ciphertext); err != nil {
					return a, err
				}
				grants, err = saved(ctx, route)
			default:
				return a, domain.ErrUnavailable
			}
			if err != nil {
				return a, err
			}
			if grants == nil {
				grants = []string{}
			}
			a.ModelGrants = mustJSON(grants)
			if err := tx.Exec("UPDATE ai.supplier_account SET model_grants=?::jsonb, verified_at=clock_timestamp() WHERE id=?", string(a.ModelGrants), a.ID).Error; err != nil {
				return a, err
			}
		}
		return a, nil
	}
	if key == "" || strings.TrimSpace(in.Name) == "" {
		return a, domain.ErrInvalid
	}
	if discover == nil || seal == nil {
		return a, domain.ErrUnavailable
	}
	route := p.probeRoute()
	endpoint, ok := application.KeyEndpointFor(route)
	if !ok || endpoint.Provider != p.Adapter {
		return a, domain.ErrProviderKeyCheckUnsupported
	}
	if err := reserveAccountFingerprint(tx, fingerprint); err != nil {
		return a, err
	}
	grants, err := discover(ctx, route, key)
	if err != nil {
		return a, err
	}
	if grants == nil {
		grants = []string{}
	}
	if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
		return a, err
	}
	group := in.QuotaGroup
	if group == "" {
		group = "account/" + in.ID.String()
	}
	a = managedAccount{ID: in.ID, Name: strings.TrimSpace(in.Name), Provider: p.Adapter, BaseURL: p.BaseURL, CredentialID: uuid.New(), QuotaGroup: group, ModelGrants: mustJSON(grants)}
	if err := tx.Exec("INSERT INTO ai.quota(name,concurrency,requests_per_minute) VALUES(?,?,?) ON CONFLICT DO NOTHING", group, p.Concurrency, p.RPM).Error; err != nil {
		return a, err
	}
	cipher, keyID, err := seal(a.ID, a.CredentialID)
	if err != nil {
		return a, err
	}
	if len(cipher) == 0 || keyID == "" {
		return a, domain.ErrInvalid
	}
	if err := tx.Exec("INSERT INTO ai.credential(id,supplier_id,key_id,ciphertext,state) VALUES(?,?,?,?,'active')", a.CredentialID, a.ID, keyID, cipher).Error; err != nil {
		return a, err
	}
	return a, tx.Exec(`INSERT INTO ai.supplier_account(id,name,provider,base_url,credential_id,quota_group,fingerprint,model_grants)
 VALUES(?,?,?,?,?,?,?,?::jsonb)`, a.ID, a.Name, a.Provider, a.BaseURL, a.CredentialID, group, fingerprint, string(a.ModelGrants)).Error
}

func (p accountPreset) probeRoute() domain.Route {
	r := domain.Route{Protocol: p.protocols()[0], BaseURL: p.BaseURL, UpstreamModel: p.Upstream}
	if r.Protocol == "media" {
		driver := p.Driver
		driver.Capabilities = []string{strings.TrimSuffix(p.Capability, ".generate")}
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
	if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai/account-key/"+fingerprint).Error; err != nil {
		return err
	}
	var exists bool
	if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.supplier_account WHERE fingerprint=?)", fingerprint).Row().Scan(&exists); err != nil {
		return err
	}
	if exists {
		return domain.ErrConflict
	}
	return nil
}

// approvedRouteCredential permits an existing custom account to reuse the key of an explicitly selected,
// verified route. Authority, endpoint, protocol, region and quota are checked again at confirmation.
func approvedRouteCredential(tx *gorm.DB, in application.Onboarding) (uuid.UUID, error) {
	r := in.Route
	var result struct{ CredentialID uuid.UUID }
	q := tx.Raw(`SELECT c.id AS credential_id FROM ai.route r JOIN ai.onboarding o ON o.id=r.id AND o.state='active'
 JOIN ai.credential c ON c.id=r.credential_id AND c.state='active'
 WHERE r.id=? AND r.enabled AND r.deleted_at IS NULL AND c.supplier_id=? AND r.quota_group=?
 AND r.document->>'base_url'=? AND r.document->>'protocol'=?
 AND r.document->'driver_config'->>'adapter_key' IS NOT DISTINCT FROM (?::jsonb)->>'adapter_key'
 AND r.document->'driver_config'->>'region' IS NOT DISTINCT FROM (?::jsonb)->>'region'
 FOR SHARE OF r,c,o`, in.CredentialRoute, r.Supplier, r.Group, r.BaseURL, r.Protocol, string(mustJSON(r.DriverConfig)), string(mustJSON(r.DriverConfig))).Scan(&result)
	if q.Error != nil {
		return uuid.Nil, q.Error
	}
	if q.RowsAffected != 1 {
		return uuid.Nil, domain.ErrConflict
	}
	return result.CredentialID, nil
}
