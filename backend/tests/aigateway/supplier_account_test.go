package aigateway_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestSupplierAccountSharesCredentialAndRequiresModelEvidence(t *testing.T) {
	db, store, _, _ := fixture(t)
	ctx := t.Context()
	var catalog []struct{ Key, Upstream string }
	require.NoError(t, db.Raw(`SELECT v.id::text||'/'||m.model_key AS key,m.payload->>'provider_model_id' AS upstream FROM catalog.model_preset m JOIN catalog.provider_preset_version v ON v.id=m.preset_version_id WHERE m.payload->>'adapter_key'='deepseek' ORDER BY m.model_key`).Scan(&catalog).Error)
	require.GreaterOrEqual(t, len(catalog), 2)
	account := uuid.New()
	in := pg.AccountOnboarding{ID: account, Provider: "deepseek", Name: "测试账号", Presets: []pg.AccountSelection{{Key: catalog[0].Key}, {Key: catalog[1].Key}}}
	var checks, seals int
	check := func(context.Context, domain.Route, string) ([]string, error) {
		checks++
		return []string{catalog[0].Upstream}, nil
	}
	seal := func(supplier, _ uuid.UUID) ([]byte, string, error) {
		seals++
		require.Equal(t, account, supplier)
		return []byte("sealed"), "test", nil
	}
	mac := testProviderKeyMAC(t)
	preview, err := store.DiscoverAccount(ctx, pg.AccountDiscovery{ID: account, Provider: in.Provider, Preset: in.Presets[0].Key, Key: "test-key"}, mac, check, seal, nil)
	require.NoError(t, err)
	require.Contains(t, preview.Granted, catalog[0].Key)
	require.NotContains(t, preview.Granted, catalog[1].Key)
	require.NotContains(t, preview.Ticket, "test-key")
	in.Ticket = preview.Ticket
	wrong := in
	wrong.ID = uuid.New()
	_, err = store.OnboardAccount(ctx, wrong, mac)
	require.ErrorIs(t, err, domain.ErrConflict)
	var before int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.supplier_account WHERE id=?", account).Row().Scan(&before))
	require.Zero(t, before)
	out, err := store.OnboardAccount(ctx, in, mac)
	require.NoError(t, err)
	require.Len(t, out, 2)
	require.Equal(t, "active", out[0].State)
	require.Equal(t, "permission_pending", out[1].State)
	in.Presets = in.Presets[:1]
	out, err = store.OnboardAccount(ctx, in, mac)
	require.NoError(t, err)
	require.Equal(t, "active", out[0].State)
	require.Equal(t, 1, checks)
	require.Equal(t, 1, seals)
	var credentials, routes, calls int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.credential WHERE supplier_id=?", account).Row().Scan(&credentials))
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.route WHERE document->>'supplier'=?", account.String()).Row().Scan(&routes))
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.attempt a JOIN ai.credential c ON c.id=a.credential_id WHERE c.supplier_id=?", account).Row().Scan(&calls))
	require.Equal(t, 1, credentials)
	require.Equal(t, 1, routes)
	require.Zero(t, calls)
}

func TestAuthenticatedModelListIsExact(t *testing.T) {
	client := mediaClient(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodGet, req.Method)
		require.Equal(t, "/models", req.URL.Path)
		return mediaResponse(200, `{"object":"list","data":[{"id":"model-a"},{"id":"model-ab"},{"id":"model-a"}]}`), nil
	})
	ids, err := client.DiscoverAccountModels(t.Context(), domain.Route{Protocol: "chat", BaseURL: "https://api.deepseek.com"}, "synthetic")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"model-a", "model-ab"}, ids)
	raw, _ := json.Marshal(ids)
	require.NotContains(t, string(raw), "synthetic")
}

// Catalogue execution fixtures supply model entitlement independently of their synthetic auth response.
func fixtureModelGrant(verify func(context.Context, domain.Route, string) error) func(context.Context, domain.Route, string) ([]string, error) {
	return func(ctx context.Context, r domain.Route, key string) ([]string, error) {
		if err := verify(ctx, r, key); err != nil {
			return nil, err
		}
		return []string{r.UpstreamModel}, nil
	}
}

// One authenticated lookup covers the batch. A retry and a later rotation must not duplicate active bindings.
func TestSupplierAccountFiveSelectionsAndAtomicRotation(t *testing.T) {
	db, store, model, actor := fixture(t)
	ctx := t.Context()
	var presets []struct{ Key, Upstream, Capability string }
	require.NoError(t, db.Raw(`SELECT v.id::text||'/'||m.model_key AS key,m.payload->>'provider_model_id' AS upstream,m.payload->>'capability' AS capability FROM catalog.model_preset m JOIN catalog.provider_preset_version v ON v.id=m.preset_version_id WHERE m.payload->>'adapter_key'='openai' AND m.payload->>'provider_model_id' IN
 ('gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-sol','gpt-6.1-terra','gpt-image-2.6-sunburst')
 ORDER BY (m.payload->>'capability'='text.generate') DESC,m.model_key`).Scan(&presets).Error)
	require.Len(t, presets, 5)
	in := pg.AccountOnboarding{ID: uuid.New(), Provider: "openai", Name: "批量接入验收"}
	var grants []string
	for _, p := range presets {
		in.Presets = append(in.Presets, pg.AccountSelection{Key: p.Key})
		if p.Capability == "text.generate" {
			grants = append(grants, p.Upstream)
		}
	}
	require.Len(t, grants, 4)
	mac := testProviderKeyMAC(t)
	lookups, seals := 0, 0
	discover := func(context.Context, domain.Route, string) ([]string, error) { lookups++; return grants, nil }
	seal := func(uuid.UUID, uuid.UUID) ([]byte, string, error) { seals++; return []byte("sealed"), "fixture", nil }
	out, err := discoverAndPublish(ctx, store, in, "first-key", mac, discover, seal, nil)
	require.NoError(t, err)
	for i, b := range out {
		if i < 4 {
			require.Equal(t, "active", b.State, b.Key)
		} else {
			require.Equal(t, "permission_pending", b.State)
		}
	}
	require.Equal(t, 1, lookups)
	require.Equal(t, 1, seals)
	var old uuid.UUID
	var group, base string
	var concurrency, rpm int
	require.NoError(t, db.Raw("SELECT a.credential_id,a.quota_group,a.base_url,q.concurrency,q.requests_per_minute FROM ai.supplier_account a JOIN ai.quota q ON q.name=a.quota_group WHERE a.id=?", in.ID).Row().Scan(&old, &group, &base, &concurrency, &rpm))
	lookupStored := func(_ context.Context, r domain.Route) ([]string, error) {
		require.Equal(t, old, r.Credential)
		require.Equal(t, []byte("sealed"), r.Ciphertext)
		return grants, nil
	}
	replay, err := discoverAndPublish(ctx, store, in, "", mac, nil, nil, lookupStored)
	require.NoError(t, err)
	require.Equal(t, out, replay)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.supplier_binding WHERE account_id=?", in.ID).Row().Scan(&count))
	require.Equal(t, 5, count)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.attempt WHERE credential_id=?", old).Row().Scan(&count))
	require.Zero(t, count)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE scope_id=? AND request_id IS NOT NULL", actor.ScopeID).Row().Scan(&count))
	require.Zero(t, count)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.route r JOIN ai.model m ON m.id=r.model_id WHERE r.credential_id=? AND r.enabled AND r.document->'purchase'=m.document->'price'", old).Row().Scan(&count))
	require.Equal(t, 4, count)
	// A paid trial can reuse the credential only for this account's endpoint and quota, after an exact budget confirmation.
	trial := application.Onboarding{Route: domain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: in.ID, Group: group, Protocol: "chat", BaseURL: base, UpstreamModel: "custom-trial", Purchase: model.Price}, Scope: actor.ScopeID, Concurrency: concurrency, RPM: rpm, Verification: application.GenerationTrial}
	wrong := trial
	wrong.Route.BaseURL = "https://api.deepseek.com"
	require.ErrorIs(t, store.PrepareOnboarding(ctx, wrong), domain.ErrConflict)
	require.NoError(t, store.PrepareOnboarding(ctx, trial))
	review, err := store.ReviewOnboarding(ctx, trial.Route.ID)
	require.NoError(t, err)
	require.True(t, review.StoredCredential)
	_, err = store.ConfirmOnboarding(ctx, trial.Route.ID, 0, 0, nil)
	require.ErrorIs(t, err, domain.ErrBudget)
	_, err = store.ConfirmOnboarding(ctx, trial.Route.ID, review.Plan.Credits, review.Plan.PurchaseMicros, nil)
	require.NoError(t, err)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.credential WHERE supplier_id=?", in.ID).Row().Scan(&count))
	require.Equal(t, 1, count)
	incomplete := func(context.Context, domain.Route, string) ([]string, error) { return grants[:1], nil }
	require.ErrorIs(t, store.RotateAccount(ctx, in.ID, old, "new-key", mac, incomplete, seal), domain.ErrModelGrantPending)
	require.Equal(t, 1, seals)
	require.NoError(t, store.RotateAccount(ctx, in.ID, old, "new-key", mac, discover, seal))
	require.NoError(t, store.RotateAccount(ctx, in.ID, old, "new-key", mac, discover, seal))
	require.Equal(t, 2, seals)
	var next uuid.UUID
	var state string
	require.NoError(t, db.Raw("SELECT a.credential_id,c.state FROM ai.supplier_account a JOIN ai.credential c ON c.id=? WHERE a.id=?", old, in.ID).Row().Scan(&next, &state))
	require.Equal(t, "draining", state)
	require.NotEqual(t, old, next)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.supplier_binding b JOIN ai.route r ON r.id=b.route_id WHERE b.account_id=? AND r.enabled AND r.credential_id=?", in.ID, next).Row().Scan(&count))
	require.Equal(t, 4, count)
	require.ErrorIs(t, store.RotateAccount(ctx, in.ID, old, "third-key", mac, discover, seal), domain.ErrConflict)
	require.NoError(t, store.CredentialState(ctx, next, "revoked"))
	_, err = discoverAndPublish(ctx, store, in, "", mac, nil, nil, lookupStored)
	require.ErrorIs(t, err, domain.ErrConflict)
}
func TestBackupExcludesSharedAccountOrQuota(t *testing.T) {
	for _, dimension := range []string{"account", "quota"} {
		t.Run(dimension, func(t *testing.T) {
			db, store, m, actor := fixture(t)
			c := call(t, m, actor)
			d, err := store.Admit(t.Context(), c)
			require.NoError(t, err)
			require.NoError(t, db.Exec("UPDATE ai.route SET enabled=false WHERE model_id=? AND id<>?", m.ID, d.Route.ID).Error)
			other := d.Route
			other.ID, other.Credential = uuid.New(), uuid.New()
			other.KeyID, other.Ciphertext = "", nil
			if dimension == "account" {
				other.Group = uuid.NewString()
			} else {
				other.Supplier = uuid.New()
			}
			require.NoError(t, store.PublishRoute(t.Context(), other, []byte("fixture"), "fixture", 2, 10000))
			next, err := store.Backup(t.Context(), d)
			require.ErrorIs(t, err, domain.ErrUnavailable)
			require.False(t, next.Send)
			var n int
			require.NoError(t, db.Raw("SELECT count(*) FROM ai.attempt WHERE request_id=?", c.ID).Row().Scan(&n))
			require.Equal(t, 1, n)
		})
	}
}

func TestSharedQuotaCooldownAllowsOneRecoveryCall(t *testing.T) {
	db, store, m, actor := fixture(t)
	ctx := t.Context()
	var group string
	for i := 0; i < 3; i++ {
		d, err := store.Admit(ctx, call(t, m, actor))
		require.NoError(t, err)
		group = d.Route.Group
		_, err = store.ReleaseNotSent(ctx, d, application.ErrNotSent)
		require.NoError(t, err)
	}
	var cooling bool
	require.NoError(t, db.Raw("SELECT cooldown_until>clock_timestamp() FROM ai.quota WHERE name=?", group).Row().Scan(&cooling))
	require.True(t, cooling)
	backup, err := store.Admit(ctx, call(t, m, actor))
	require.NoError(t, err)
	require.NotEqual(t, group, backup.Route.Group)
	require.NoError(t, db.Exec("UPDATE ai.quota SET cooldown_until=clock_timestamp()-interval '1 millisecond' WHERE name=?", group).Error)
	probe, err := store.Admit(ctx, call(t, m, actor))
	require.NoError(t, err)
	require.Equal(t, group, probe.Route.Group)
	concurrent, err := store.Admit(ctx, call(t, m, actor))
	require.NoError(t, err)
	require.NotEqual(t, group, concurrent.Route.Group)
	receipt := domain.Receipt{Body: json.RawMessage(`{}`), Usage: domain.Usage{Input: 1, Output: 1}}
	receipt.PurchaseMicros, err = probe.Route.Purchase.Cost(receipt.Usage)
	require.NoError(t, err)
	require.NoError(t, store.SaveReceipt(ctx, probe.Call.ID, probe.Attempt, receipt))
	require.NoError(t, db.Raw("SELECT cooldown_until IS NOT NULL FROM ai.quota WHERE name=?", group).Row().Scan(&cooling))
	require.False(t, cooling)
}

func TestSingleRouteRejectsAuthenticationWithoutExactGrant(t *testing.T) {
	db, store, m, actor := fixture(t)
	ctx := t.Context()
	in := application.Onboarding{Route: domain.Route{ID: uuid.New(), ModelID: m.ID, Supplier: uuid.New(), Group: uuid.NewString(), Protocol: "chat", BaseURL: "https://api.deepseek.com", UpstreamModel: "model", Purchase: m.Price},
		Scope: actor.ScopeID, Verification: application.ReadOnlyKeyVerification, Concurrency: 2, RPM: 100}
	require.NoError(t, store.PrepareOnboarding(ctx, in))
	client := mediaClient(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodGet, req.Method)
		return mediaResponse(200, `{"object":"list","data":[{"id":"model-extra"}]}`), nil
	})
	_, err := store.ConfirmProviderAccess(ctx, in.Route.ID, 0, 0, testProviderKeyMAC(t), "synthetic", client.DiscoverAccountModels, nil)
	require.ErrorIs(t, err, domain.ErrModelGrantPending)
	var routes int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.route WHERE id=?", in.Route.ID).Row().Scan(&routes))
	require.Zero(t, routes)
	mac := testProviderKeyMAC(t)
	grant := func(context.Context, domain.Route, string) ([]string, error) { return []string{"model"}, nil }
	seal := func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("fixture"), "fixture", nil }
	_, err = store.ConfirmProviderAccess(ctx, in.Route.ID, 0, 0, mac, "synthetic", grant, seal)
	require.NoError(t, err)
	require.NoError(t, db.Exec("UPDATE ai.provider_key_verification SET verified_at=clock_timestamp()-interval '6 minutes' WHERE fingerprint=(SELECT key_check_fingerprint FROM ai.onboarding WHERE id=?)", in.Route.ID).Error)
	in.Route.ID = uuid.New()
	require.NoError(t, store.PrepareOnboarding(ctx, in))
	_, err = store.ConfirmProviderAccess(ctx, in.Route.ID, 0, 0, mac, "synthetic", client.DiscoverAccountModels, seal)
	require.ErrorIs(t, err, domain.ErrModelGrantPending)
}

func TestOptionalCredentialRoutePreservesExistingCommandHashes(t *testing.T) {
	in := application.PrepareOnboardingInput{}
	raw, err := json.Marshal(in)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "credential_route")
	in.CredentialRoute = uuid.New()
	raw, err = json.Marshal(in)
	require.NoError(t, err)
	require.Contains(t, string(raw), in.CredentialRoute.String())
}

func TestSupplierDiscoveryUsesAccountScopedDirectories(t *testing.T) {
	for _, tt := range []struct {
		base  string
		paths []string
	}{
		{"https://ark.cn-beijing.volces.com/api/v3", []string{"/api/v3/models"}},
		{"https://openrouter.ai/api/v1", []string{"/api/v1/key", "/api/v1/models/user"}},
	} {
		t.Run(tt.base, func(t *testing.T) {
			var paths []string
			c := mediaClient(func(req *http.Request) (*http.Response, error) {
				paths = append(paths, req.URL.Path)
				require.Equal(t, "Bearer synthetic", req.Header.Get("Authorization"))
				if req.URL.Path == "/api/v1/key" {
					return mediaResponse(200, `{"data":{"label":"fixture"}}`), nil
				}
				return mediaResponse(200, `{"data":[{"id":"model-a"},{"id":"model-a"},{"id":"vendor/image"}]}`), nil
			})
			ids, err := c.DiscoverAccountModels(t.Context(), domain.Route{Protocol: "chat", BaseURL: tt.base}, "synthetic")
			require.NoError(t, err)
			require.Equal(t, tt.paths, paths)
			require.Equal(t, []string{"model-a", "vendor/image"}, ids)
		})
	}
}

func TestSupplierMediaPresetActivation(t *testing.T) {
	db, store, _, _ := fixture(t)
	for _, adapter := range []string{"openai", "volcengine_ark", "openrouter", "volcengine_speech"} {
		t.Run(adapter, func(t *testing.T) {
			var rows []struct{ Key, Upstream, Capability string }
			require.NoError(t, db.Raw(`SELECT v.id::text||'/'||m.model_key AS key,m.payload->>'provider_model_id' AS upstream,m.payload->>'capability' AS capability FROM catalog.model_preset m JOIN catalog.provider_preset_version v ON v.id=m.preset_version_id WHERE v.version_no=(SELECT max(version_no) FROM catalog.provider_preset_version WHERE preset_id=v.preset_id) AND m.payload->>'adapter_key'=? AND m.payload->>'capability' IN ('image.generate','video.generate','audio.generate') AND m.payload->>'lifecycle' IN ('active','alias') ORDER BY m.model_key`, adapter).Scan(&rows).Error)
			in := pg.AccountOnboarding{ID: uuid.New(), Provider: adapter, Name: "预设验收"}
			var grants []string
			for _, r := range rows {
				if adapter == "volcengine_speech" && r.Upstream != "seed-tts-2.0" {
					continue
				}
				in.Presets = append(in.Presets, pg.AccountSelection{Key: r.Key})
				grants = append(grants, r.Upstream)
			}
			require.NotEmpty(t, in.Presets)
			out, err := discoverAndPublish(t.Context(), store, in, uuid.NewString(), testProviderKeyMAC(t), func(context.Context, domain.Route, string) ([]string, error) { return grants, nil }, func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("sealed"), "test", nil }, nil)
			require.NoError(t, err)
			active := map[string]bool{}
			for _, b := range out {
				for _, r := range rows {
					if b.Key == r.Key {
						t.Log(r.Upstream, b.State)
						if b.State == "active" {
							active[r.Capability] = true
						}
					}
				}
			}
			if adapter == "volcengine_speech" {
				require.True(t, active["audio.generate"])
			} else {
				require.True(t, active["image.generate"])
			}
			if adapter == "volcengine_ark" {
				require.True(t, active["video.generate"])
			}
		})
	}
}

func TestOpenAITextAndImageShareOneDiscovery(t *testing.T) {
	db, store, _, _ := fixture(t)
	var keys []string
	require.NoError(t, db.Raw(`SELECT v.id::text||'/'||m.model_key FROM catalog.model_preset m JOIN catalog.provider_preset_version v ON v.id=m.preset_version_id WHERE m.payload->>'adapter_key'='openai' AND m.payload->>'provider_model_id' IN ('gpt-6.2-sol','gpt-image-2.6-flare') ORDER BY m.model_key`).Scan(&keys).Error)
	require.Len(t, keys, 2)
	in := pg.AccountOnboarding{ID: uuid.New(), Provider: "openai", Name: "OpenAI fixture", Presets: []pg.AccountSelection{{Key: keys[0]}, {Key: keys[1]}}}
	checks := 0
	client := mediaClient(func(req *http.Request) (*http.Response, error) {
		checks++
		require.Equal(t, "GET", req.Method)
		require.Equal(t, "api.openai.com", req.Host)
		require.Equal(t, "/v1/models", req.URL.Path)
		require.Equal(t, "Bearer fixture", req.Header.Get("Authorization"))
		return mediaResponse(200, `{"object":"list","data":[{"id":"gpt-6.2-sol"},{"id":"gpt-image-2.6-flare"}]}`), nil
	})
	seal := func(id, _ uuid.UUID) ([]byte, string, error) {
		require.Equal(t, in.ID, id)
		return []byte("sealed"), "test", nil
	}
	out, err := discoverAndPublish(t.Context(), store, in, "fixture", testProviderKeyMAC(t), client.DiscoverAccountModels, seal, nil)
	require.NoError(t, err)
	require.Len(t, out, 2)
	for _, b := range out {
		require.Equal(t, "active", b.State)
	}
	require.Equal(t, 1, checks)
	var routes, credentials, attempts int
	require.NoError(t, db.Raw(`SELECT count(distinct b.route_id),count(distinct c.id),count(a.id) FROM ai.supplier_binding b JOIN ai.credential c ON c.supplier_id=b.account_id LEFT JOIN ai.attempt a ON a.credential_id=c.id WHERE b.account_id=?`, in.ID).Row().Scan(&routes, &credentials, &attempts))
	require.Equal(t, 2, routes)
	require.Equal(t, 1, credentials)
	require.Zero(t, attempts)
}

func discoverAndPublish(ctx context.Context, store *pg.Store, in pg.AccountOnboarding, key string, mac []byte, discover func(context.Context, domain.Route, string) ([]string, error), seal func(uuid.UUID, uuid.UUID) ([]byte, string, error), saved func(context.Context, domain.Route) ([]string, error)) ([]pg.AccountBinding, error) {
	result, err := store.DiscoverAccount(ctx, pg.AccountDiscovery{ID: in.ID, Provider: in.Provider, Preset: in.Presets[0].Key, Key: key}, mac, discover, seal, saved)
	if err != nil {
		return nil, err
	}
	in.Ticket = result.Ticket
	return store.OnboardAccount(ctx, in, mac)
}

// The equivalence assertion exists only inside the rolled-back fixture. It is
// not production evidence for these providers, their regions or model versions.
func TestReviewedEquivalenceUsesOneProduct(t *testing.T) {
	db, _, _, actor := fixture(t)
	tx := db.Begin()
	require.NoError(t, tx.Error)
	defer tx.Rollback()
	store := pg.New(tx, actor, fixtureAuthority)
	logical := "test-" + uuid.NewString()
	var ids []uuid.UUID
	for _, spec := range []struct{ adapter, upstream string }{{"volcengine_ark", "deepseek-v4-pro-ga-260813"}, {"deepseek", "deepseek-v4-pro"}} {
		var key string
		require.NoError(t, tx.Raw(`INSERT INTO catalog.model_equivalence(preset_version_id,model_key,logical_name,evidence)
 SELECT m.preset_version_id,m.model_key,?,'isolated equivalence fixture' FROM catalog.model_preset m
 JOIN catalog.provider_preset_version v ON v.id=m.preset_version_id
 WHERE m.payload->>'adapter_key'=? AND m.payload->>'provider_model_id'=? ORDER BY v.version_no DESC LIMIT 1
 RETURNING preset_version_id::text||'/'||model_key`, logical, spec.adapter, spec.upstream).Row().Scan(&key))
		in := pg.AccountOnboarding{ID: uuid.New(), Provider: spec.adapter, Name: "isolated", Presets: []pg.AccountSelection{{Key: key}}}
		out, err := discoverAndPublish(t.Context(), store, in, "fixture", testProviderKeyMAC(t), func(context.Context, domain.Route, string) ([]string, error) { return []string{spec.upstream}, nil }, func(uuid.UUID, uuid.UUID) ([]byte, string, error) { return []byte("sealed"), "fixture", nil }, nil)
		require.NoError(t, err)
		require.Equal(t, "active", out[0].State, spec.adapter)
		var modelID uuid.UUID
		require.NoError(t, tx.Raw("SELECT model_id FROM ai.route WHERE id=?", out[0].RouteID).Row().Scan(&modelID))
		ids = append(ids, modelID)
	}
	require.Equal(t, ids[0], ids[1])
}
