package catalog_test

import (
	"encoding/json"
	"os"

	"github.com/StephenQiu30/glowloom-server/backend/tests/catalogfixture"

	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestPresetModelsInstantiateAtomicallyWithoutCopyingPublication(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_CATALOG_DB_DSN")
	if dsn == "" {
		t.Skip("requires disposable catalog database")
	}
	conn, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New(), PlatformRole: "platform_admin"}
	require.NoError(t, conn.DB.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash,must_change_password,platform_role) VALUES(?,?,?,'Preset Admin','producer','synthetic',false,'platform_admin')`, actor.ID, actor.OrgID, "preset-"+actor.ID.String()).Error)
	actor = identityfixture.Session(t, conn.DB, actor)
	service := catalogapp.NewProviderPresets(app.NewCatalogStore(conn.DB))
	doc := domain.PresetDocument{SchemaVersion: 1, Name: "Complete OpenRouter", Config: catalogfixture.BuiltinPresets()[1].Config, ModelTemplates: []domain.PresetModelTemplate{presetTextTemplate()}}
	preset, err := service.Save(t.Context(), actor, catalogapp.SavePresetInput{Slug: "models-" + uuid.NewString(), RequestID: uuid.New(), Document: doc, PreviewHash: doc.Digest()})
	require.NoError(t, err)
	input := catalogapp.ConnectPresetInput{VersionID: preset.VersionID, RequestID: uuid.New()}
	receipt, err := service.Connect(t.Context(), actor, preset.ID, input)
	require.NoError(t, err)
	require.Len(t, receipt.ModelIDs, 1)
	again, err := service.Connect(t.Context(), actor, preset.ID, input)
	require.NoError(t, err)
	require.Equal(t, receipt, again)
	var snapshot struct {
		ProviderStatus, Name, Key, ModelStatus, ReleaseStatus string
		CredentialCount, ValidationCount, PriceCount          int64
	}
	require.NoError(t, conn.DB.Raw(`SELECT p.status AS provider_status,p.name,p.key,m.status AS model_status,r.status AS release_status,
 (SELECT count(*) FROM catalog.provider_credential WHERE provider_id=p.id) AS credential_count,
 (SELECT count(*) FROM catalog.model_validation WHERE release_id=r.id) AS validation_count,
 (SELECT count(*) FROM catalog.price_rule_version WHERE model_profile_id=m.id) AS price_count
 FROM catalog.provider p JOIN catalog.model_profile m ON m.provider_id=p.id JOIN catalog.model_release r ON r.model_id=m.id WHERE p.id=?`, receipt.ProviderID).Scan(&snapshot).Error)
	require.Equal(t, "disabled", snapshot.ProviderStatus)
	require.Equal(t, "disabled", snapshot.ModelStatus)
	require.Equal(t, "draft", snapshot.ReleaseStatus)
	require.Contains(t, snapshot.Name, doc.Name)
	require.Equal(t, "connection-"+input.RequestID.String(), snapshot.Key)
	require.Zero(t, snapshot.CredentialCount)
	require.Zero(t, snapshot.ValidationCount)
	require.EqualValues(t, 1, snapshot.PriceCount)
	// A failure after the first model insert must roll back the whole connection.
	broken := doc
	broken.ModelTemplates = append([]domain.PresetModelTemplate{}, doc.ModelTemplates...)
	second := presetTextTemplate()
	second.Key = "reject"
	second.Name = "preset-reject-" + uuid.NewString()
	broken.ModelTemplates = append(broken.ModelTemplates, second)
	failedPreset, err := service.Save(t.Context(), actor, catalogapp.SavePresetInput{Slug: "failed-" + uuid.NewString(), RequestID: uuid.New(), Document: broken, PreviewHash: broken.Digest()})
	require.NoError(t, err)
	trigger := "preset_fail_" + uuid.New().String()[:8]
	require.NoError(t, conn.DB.Exec(`CREATE FUNCTION catalog.`+trigger+`() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.display_name='`+second.Name+`' THEN RAISE EXCEPTION 'fixture fault'; END IF; RETURN NEW; END $$`).Error)
	require.NoError(t, conn.DB.Exec(`CREATE TRIGGER `+trigger+` BEFORE INSERT ON catalog.model_profile FOR EACH ROW EXECUTE FUNCTION catalog.`+trigger+`()`).Error)
	t.Cleanup(func() {
		_ = conn.DB.Exec(`DROP TRIGGER IF EXISTS ` + trigger + ` ON catalog.model_profile`).Error
		_ = conn.DB.Exec(`DROP FUNCTION IF EXISTS catalog.` + trigger + `()`).Error
	})
	before := int64(0)
	require.NoError(t, conn.DB.Raw(`SELECT count(*) FROM catalog.provider`).Scan(&before).Error)
	_, err = service.Connect(t.Context(), actor, failedPreset.ID, catalogapp.ConnectPresetInput{VersionID: failedPreset.VersionID, RequestID: uuid.New()})
	require.Error(t, err)
	var after int64
	require.NoError(t, conn.DB.Raw(`SELECT count(*) FROM catalog.provider`).Scan(&after).Error)
	require.Equal(t, before, after)
}

func TestPresetCandidatesCreateOnlyDraftProfilesAndReplayExactly(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_CATALOG_DB_DSN")
	if dsn == "" {
		t.Skip("requires disposable catalog database")
	}
	conn, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New(), PlatformRole: "platform_admin"}
	require.NoError(t, conn.DB.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash,must_change_password,platform_role) VALUES(?,?,?,'Candidate Admin','producer','synthetic',false,'platform_admin')`, actor.ID, actor.OrgID, "candidate-"+actor.ID.String()).Error)
	actor = identityfixture.Session(t, conn.DB, actor)
	service := catalogapp.NewProviderPresets(app.NewCatalogStore(conn.DB))
	catalog := catalogfixture.BuiltinModelCatalog("deepseek")
	input := catalogapp.ConnectPresetInput{VersionID: uuid.MustParse("6da07a11-0000-4000-8000-000000000004"), RequestID: uuid.New(), CatalogVersion: catalog.Version, CandidateKeys: []string{"ds-pro", "ds-flash"}}
	presetID := uuid.MustParse("6da07a10-0000-4000-8000-000000000004")
	receipt, err := service.Connect(t.Context(), actor, presetID, input)
	require.NoError(t, err)
	require.Len(t, receipt.ModelIDs, 2)
	again, err := service.Connect(t.Context(), actor, presetID, input)
	require.NoError(t, err)
	require.Equal(t, receipt, again)
	for i, id := range receipt.ModelIDs {
		var row struct {
			Status                     string
			Candidate                  []byte
			Versions, Prices, Releases int64
		}
		require.NoError(t, conn.DB.Raw(`SELECT status,candidate_snapshot AS candidate,(SELECT count(*) FROM catalog.model_profile_version WHERE model_profile_id=m.id) AS versions,(SELECT count(*) FROM catalog.price_rule_version WHERE model_profile_id=m.id) AS prices,(SELECT count(*) FROM catalog.model_release WHERE model_id=m.id) AS releases FROM catalog.model_profile m WHERE id=?`, id).Scan(&row).Error)
		require.Equal(t, "disabled", row.Status)
		require.Zero(t, row.Versions)
		require.Zero(t, row.Prices)
		require.Zero(t, row.Releases)
		var snapshot domain.ModelCandidateSelection
		require.NoError(t, json.Unmarshal(row.Candidate, &snapshot))
		require.Equal(t, input.CandidateKeys[i], snapshot.Model.Key)
		require.Equal(t, catalog.Version, snapshot.CatalogVersion)
		detail, err := app.NewCatalogStore(conn.DB).ReadAdminModel(t.Context(), actor, id)
		require.NoError(t, err)
		require.NotNil(t, detail.PricePreset)
		require.Equal(t, "CNY", detail.PricePreset.Currency)
		require.NotEmpty(t, detail.PricePreset.ReferenceLines)
		require.Empty(t, detail.Prices)
	}
	input.RequestID = uuid.New()
	input.CandidateKeys = []string{"or-gpt-chat"}
	_, err = service.Connect(t.Context(), actor, presetID, input)
	require.Error(t, err)
	var count int64
	require.NoError(t, conn.DB.Raw(`SELECT count(*) FROM catalog.provider WHERE key=?`, "connection-"+input.RequestID.String()).Scan(&count).Error)
	require.Zero(t, count)
}

func TestAddModelFromConnectedPreset(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_CATALOG_DB_DSN")
	if dsn == "" {
		t.Skip("requires disposable catalog database")
	}
	conn, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New(), PlatformRole: "platform_admin"}
	require.NoError(t, conn.DB.Exec(`INSERT INTO identity."user"(id,org_id,login_name,display_name,role,password_hash,must_change_password,platform_role)
		VALUES(?,?,?,'Model Admin','producer','synthetic',false,'platform_admin')`, actor.ID, actor.OrgID, "model-"+actor.ID.String()).Error)
	actor = identityfixture.Session(t, conn.DB, actor)
	store := app.NewCatalogStore(conn.DB)
	presets := catalogapp.NewProviderPresets(store)
	configs := catalogapp.NewProviderConfigs(store)
	presetID := uuid.MustParse("6da07a10-0000-4000-8000-000000000004")
	connection, err := presets.Connect(t.Context(), actor, presetID, catalogapp.ConnectPresetInput{
		VersionID: uuid.MustParse("6da07a11-0000-4000-8000-000000000004"), RequestID: uuid.New(),
	})
	require.NoError(t, err)
	config, err := configs.Read(t.Context(), actor, connection.ProviderID)
	require.NoError(t, err)
	require.NotNil(t, config.ModelCatalog)
	input := catalogapp.AddPresetModelInput{ConfigID: config.ID, CatalogVersion: config.ModelCatalog.Version, CandidateKey: "ds-flash", RequestID: uuid.New()}
	_, err = configs.AddModel(t.Context(), actor, connection.ProviderID, input)
	require.ErrorIs(t, err, catalogapp.ErrCredentialNotFound)
	require.NoError(t, conn.DB.Exec(`INSERT INTO catalog.provider_credential(id,provider_id,label,ciphertext,key_id,last4)
		VALUES(?,?,'synthetic test',?,'isolated-only','test')`, uuid.New(), connection.ProviderID, []byte("synthetic")).Error)
	invalid := input
	invalid.ConfigID = uuid.New()
	_, err = configs.AddModel(t.Context(), actor, connection.ProviderID, invalid)
	require.ErrorIs(t, err, catalogapp.ErrPresetConflict)
	model, err := configs.AddModel(t.Context(), actor, connection.ProviderID, input)
	require.NoError(t, err)
	require.Equal(t, domain.ModelDisabled, model.Status)
	require.NotEqual(t, uuid.Nil, model.CurrentVersionID)
	replay, err := configs.AddModel(t.Context(), actor, connection.ProviderID, input)
	require.NoError(t, err)
	require.Equal(t, model.ID, replay.ID)
	input.RequestID = uuid.New()
	repeated, err := configs.AddModel(t.Context(), actor, connection.ProviderID, input)
	require.NoError(t, err)
	require.Equal(t, model.ID, repeated.ID)
	var models, releases int64
	require.NoError(t, conn.DB.Raw(`SELECT count(*) FROM catalog.model_profile WHERE provider_id=?`, connection.ProviderID).Scan(&models).Error)
	require.NoError(t, conn.DB.Raw(`SELECT count(*) FROM catalog.model_release WHERE model_id=?`, model.ID).Scan(&releases).Error)
	require.EqualValues(t, 1, models)
	require.Zero(t, releases)

	check, err := configs.CheckModel(t.Context(), actor, model.ID)
	require.NoError(t, err)
	require.True(t, check.ParametersValid)
	require.Equal(t, model.CurrentVersionID, check.ModelVersionID)
	require.Equal(t, config.ID, check.ConfigVersionID)
	require.NotNil(t, check.CredentialID)

	custom := catalogapp.AddPresetModelInput{ConfigID: config.ID, CatalogVersion: config.ModelCatalog.Version,
		CustomModelID: "fixture-text", Capability: "text.generate", RequestID: uuid.New()}
	manual, err := configs.AddModel(t.Context(), actor, connection.ProviderID, custom)
	require.NoError(t, err)
	require.NotEqual(t, model.ID, manual.ID)
	require.Equal(t, uuid.Nil, manual.CurrentVersionID, "unknown manual ID remains a draft until its parameters are supplied")
	config, err = configs.Read(t.Context(), actor, connection.ProviderID)
	require.NoError(t, err)
	require.Len(t, config.ConfiguredModels, 2)
	page, err := catalogapp.NewAdminModelsQuery(store).List(t.Context(), actor, catalogapp.AdminModelListInput{Limit: 1, ProviderID: connection.ProviderID})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, connection.ProviderID, page.Items[0].ProviderID)
	require.False(t, page.Items[0].HasPublication)
	require.NotNil(t, page.Next)
	require.NoError(t, conn.DB.Exec(`INSERT INTO catalog.price_rule_version
		(id, model_profile_id, version_no, unit, rule, effective_from)
		VALUES (?, ?, 1, 'per_request', '{}'::jsonb, now())`, uuid.New(), manual.ID).Error)
	query := catalogapp.NewAdminModelsQuery(store)
	inputPage := catalogapp.AdminModelListInput{Limit: 10, ProviderID: connection.ProviderID, Capability: "text.generate", Status: "unavailable"}
	unavailable, err := query.List(t.Context(), actor, inputPage)
	require.NoError(t, err)
	require.Len(t, unavailable.Items, 2)
	ids := []uuid.UUID{}
	for _, item := range unavailable.Items {
		require.False(t, item.Available)
		ids = append(ids, item.ID)
	}
	require.ElementsMatch(t, []uuid.UUID{model.ID, manual.ID}, ids)
	inputPage.Status = "available"
	available, err := query.List(t.Context(), actor, inputPage)
	require.NoError(t, err)
	require.Empty(t, available.Items)
}

func TestVercelCandidatesUseTheVersionMaterializedByTheSQLSeed(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_CATALOG_DB_DSN")
	if dsn == "" {
		t.Skip("requires disposable catalog database")
	}
	conn, err := db.Open(t.Context(), dsn, noop.NewTracerProvider())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New(), PlatformRole: "platform_admin"}
	require.NoError(t, conn.DB.Exec(`INSERT INTO identity."user"
        (id,org_id,login_name,display_name,role,password_hash,must_change_password,platform_role)
        VALUES(?,?,?,'Vercel Preset Admin','producer','synthetic',false,'platform_admin')`,
		actor.ID, actor.OrgID, "vercel-preset-"+actor.ID.String()).Error)
	actor = identityfixture.Session(t, conn.DB, actor)
	service := catalogapp.NewProviderPresets(app.NewCatalogStore(conn.DB))
	presets, err := service.List(t.Context(), actor)
	require.NoError(t, err)
	for _, preset := range presets {
		if preset.Origin != "builtin" || preset.Slug != "vercel" {
			continue
		}
		require.GreaterOrEqual(t, preset.Version, 2)
		assertPublicCandidates(t, "vercel", preset.ModelCatalog)
		assertCoreModelFamilies(t, preset.ModelCatalog, "vercel")
		models, err := preset.ModelCatalog.Select(preset.ModelCatalog.Version, []string{"vercel-gemini-image"})
		require.NoError(t, err)
		require.Len(t, models, 1)
		require.NotNil(t, models[0].Execution)
		require.JSONEq(t, "[]", string(models[0].Execution.ParamSchema))

		// The seed created the new snapshot without altering version 1.
		var rows []struct {
			VersionNo  int
			ParamCount int
		}
		require.NoError(t, conn.DB.Raw(`SELECT v.version_no,
            jsonb_array_length(m.payload->'execution'->'param_schema') AS param_count
            FROM catalog.provider_preset_version v
            JOIN catalog.model_preset m ON m.preset_version_id=v.id
            WHERE v.preset_id=? AND v.version_no IN (1,2) AND m.model_key='vercel-gemini-image'
            ORDER BY v.version_no`, preset.ID).Scan(&rows).Error)
		require.Len(t, rows, 2)
		require.Equal(t, 1, rows[0].VersionNo)
		require.Positive(t, rows[0].ParamCount)
		require.Equal(t, 2, rows[1].VersionNo)
		require.Zero(t, rows[1].ParamCount)
		return
	}
	t.Fatal("builtin Vercel preset missing from the seeded store")
}
