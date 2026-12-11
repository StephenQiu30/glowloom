package catalog_test

import (
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/credentialseal"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/providerprobe"
	catalogflow "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/task"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/providerhttp"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/catalogfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func TestVolcengineWholeCatalogAndSpeechOnboardingUseRealStores(t *testing.T) {
	for _, slug := range []string{"volcengine-ark", "volcengine-speech", "openai"} {
		t.Run(slug, func(t *testing.T) {
			ctx, database := modelCatalogDB(t)
			org := insertModelCatalogOrganization(ctx, t, database)
			actor := insertModelCatalogActor(ctx, t, database, org)
			require.NoError(t, database.Exec(`UPDATE identity."user" SET platform_role='platform_admin' WHERE id=?`, actor.ID).Error)
			actor = identityfixture.Session(t, database, actor)
			project := insertModelCatalogProject(ctx, t, database, actor, false)
			if slug == "openai" {
				require.NoError(t, database.Exec(`UPDATE workspace.project SET allow_overseas_models=true WHERE id=?`, project).Error)
			}
			require.NoError(t, database.Exec(`INSERT INTO billing.budget(id,project_id,limit_micros) VALUES(?,?,0)`, uuid.New(), project).Error)
			store := app.NewCatalogStore(database)
			presets := catalogapp.NewProviderPresets(store)
			list, err := presets.List(ctx, actor)
			require.NoError(t, err)
			var preset domain.Preset
			for _, p := range list {
				if p.Slug == slug {
					preset = p
				}
			}
			require.NotEqual(t, uuid.Nil, preset.ID)
			keys := []string{}
			quickModels := 0
			for _, m := range preset.ModelCatalog.Models {
				keys = append(keys, m.Key)
				if m.ProviderModelID != "seed-audio-1.0" {
					quickModels++
				}
			}
			if slug == "volcengine-ark" {
				require.Greater(t, len(keys), 16)
			}
			connected, err := presets.Connect(ctx, actor, preset.ID, catalogapp.ConnectPresetInput{RequestID: uuid.New(), VersionID: preset.VersionID, CatalogVersion: preset.ModelCatalog.Version, CandidateKeys: keys, DirectUse: true})
			require.NoError(t, err)
			seedReviewedOnboardingPrices(t, database, actor, connected, false)
			onboarding := catalogapp.NewProviderOnboarding(store)
			state, err := onboarding.Read(ctx, actor, connected.ProviderID)
			require.NoError(t, err)
			require.Len(t, state.Models, quickModels)
			require.Equal(t, "disabled", state.Status)
			private, public := testCredentialKey(t)
			der, err := x509.MarshalPKCS8PrivateKey(private)
			require.NoError(t, err)
			unsealer, err := credentialseal.NewUnsealer("volc-fixture", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
			require.NoError(t, err)
			sealer, err := credentialseal.NewSealer("volc-fixture", public)
			require.NoError(t, err)
			credential := uuid.New()
			ciphertext, err := sealer.Seal(connected.ProviderID, credential, json.RawMessage(`{"api_key":"synthetic-volc-key"}`))
			require.NoError(t, err)
			require.NoError(t, database.Exec(`INSERT INTO catalog.provider_credential(id,provider_id,label,ciphertext,key_id,last4) VALUES(?,?,'fixture',?,'volc-fixture','-key')`, credential, connected.ProviderID, ciphertext).Error)
			model := state.Models[0]
			for _, m := range state.Models {
				if m.Capability == "text.generate" {
					model = m
					break
				}
			}
			requestID := uuid.NewString()
			accepted, err := catalogapp.NewRequestCredentialTestCommand(store).ExecuteModel(ctx, actor, connected.ProviderID, credential, model.ID, requestID)
			require.NoError(t, err)
			request := catalogapp.CredentialTestRequest{TestID: accepted.TestID, ProviderID: connected.ProviderID, CredentialID: credential, ActorID: actor.ID, OrgID: actor.OrgID, RequestID: requestID}
			service := catalogapp.NewCredentialTestService(store)
			_, _, err = service.Load(ctx, request)
			require.NoError(t, err)
			calls := 0
			client := providerhttp.NewClient(&http.Client{Transport: providerTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if slug == "volcengine-speech" {
					require.Equal(t, "seed-tts-2.0", r.Header.Get("X-Api-Resource-Id"))
					return providerResponse(200, `{"code":0,"data":"SUQzAAAAAAAAAAAAAAAAAAAAAA==","usage":{"text_words":3}}`), nil
				}
				if slug == "openai" {
					require.Equal(t, "/v1/responses", r.URL.Path)
					return providerResponse(200, `{"status":"completed","output":[{"type":"message","status":"completed","content":[{"type":"output_text","text":"OK"}]}]}`), nil
				}
				return providerResponse(200, `{"choices":[{"message":{"content":"OK"},"finish_reason":"stop"}]}`), nil
			})})
			worker := providerprobe.NewScopedActivities(database, unsealer, client, store)
			result, err := worker.TestCredential(ctx, catalogflow.AgentTestInput{TestID: accepted.TestID, ActorID: actor.ID, OrgID: actor.OrgID, RequestID: requestID, ProviderID: connected.ProviderID, AdapterKey: preset.Document.Config.AdapterKey, Credential: catalogflow.AgentCredential{ID: credential, KeyID: "volc-fixture", Ciphertext: base64.StdEncoding.EncodeToString(ciphertext)}})
			require.NoError(t, err)
			require.Equal(t, "completed", result.ModelResult)
			require.Equal(t, 1, calls)
			require.NoError(t, service.Record(ctx, catalogapp.CredentialTestObservation{CredentialTestRequest: request, Result: result.Result, TestedAt: time.Now().UTC(), Last4: "-key", AuthResult: result.AuthResult, AdapterResult: result.AdapterResult, DiscoveryResult: result.DiscoveryResult, ModelResult: result.ModelResult}))
			if slug == "openai" || slug == "volcengine-ark" {
				directoryRequest := uuid.NewString()
				directory, err := catalogapp.NewRequestCredentialTestCommand(store).ExecuteDiscovery(ctx, actor, connected.ProviderID, credential, directoryRequest)
				require.NoError(t, err)
				require.Equal(t, "discovery", directory.Kind)
				discovery := catalogapp.CredentialTestRequest{Kind: "discovery", TestID: directory.TestID, ProviderID: connected.ProviderID, CredentialID: credential, ActorID: actor.ID, OrgID: actor.OrgID, RequestID: directoryRequest}
				_, _, err = service.Load(ctx, discovery)
				require.NoError(t, err)
				discoveryWorker := providerprobe.NewScopedActivities(database, unsealer, providerhttp.NewClient(&http.Client{Transport: providerTransport(func(r *http.Request) (*http.Response, error) {
					require.Equal(t, http.MethodGet, r.Method)
					if slug == "volcengine-ark" {
						require.Equal(t, "/api/v3/models", r.URL.Path)
					} else {
						require.Equal(t, "/v1/models", r.URL.Path)
					}
					return providerResponse(200, `{"data":[{"id":"directory-fixture"}]}`), nil
				})}), store)
				observed, err := discoveryWorker.TestCredential(ctx, catalogflow.AgentTestInput{TestID: directory.TestID, ActorID: actor.ID, OrgID: actor.OrgID, RequestID: directoryRequest, ProviderID: connected.ProviderID, AdapterKey: preset.Document.Config.AdapterKey, Credential: catalogflow.AgentCredential{ID: credential, KeyID: "volc-fixture", Ciphertext: base64.StdEncoding.EncodeToString(ciphertext)}})
				require.NoError(t, err)
				require.Len(t, observed.Candidates, 1)
				require.Empty(t, observed.Candidates[0].Capability)
				var before time.Time
				require.NoError(t, database.Raw("SELECT last_tested_at FROM catalog.provider_credential WHERE id=?", credential).Scan(&before).Error)
				require.NoError(t, service.Record(ctx, catalogapp.CredentialTestObservation{CredentialTestRequest: discovery, Result: observed.Result, TestedAt: time.Now().UTC(), Last4: "-key", AuthResult: observed.AuthResult, AdapterResult: observed.AdapterResult, DiscoveryResult: observed.DiscoveryResult, Candidates: observed.Candidates}))
				check, err := store.ReadProviderCheck(ctx, actor, directory.CheckID)
				require.NoError(t, err)
				require.True(t, check.Current)
				require.Len(t, check.Candidates, 1)
				require.Equal(t, "directory-fixture", check.Candidates[0].ProviderModelID)
				config, err := store.ReadConnectionConfig(ctx, actor, connected.ProviderID)
				require.NoError(t, err)
				add := catalogapp.AddPresetModelInput{ConfigID: config.ID, CredentialID: &credential, DirectoryCheckID: &directory.CheckID, DraftOnly: true, CatalogVersion: config.ModelCatalog.Version, CustomModelID: "directory-fixture", Capability: "text.generate", RequestID: uuid.New()}
				model, err := catalogapp.NewProviderConfigs(store).AddModel(ctx, actor, connected.ProviderID, add)
				require.NoError(t, err)
				require.Equal(t, domain.ModelDisabled, model.Status)
				detail, err := catalogapp.NewAdminModelsQuery(store).Detail(ctx, actor, model.ID)
				require.NoError(t, err)
				require.False(t, detail.Model.Available, "directory visibility must not grant execution availability")
				var validations int64
				require.NoError(t, database.Raw(`SELECT count(*) FROM catalog.model_validation x JOIN catalog.model_release r ON r.id=x.release_id JOIN catalog.model_profile m ON m.id=r.model_id WHERE m.provider_id=?`, connected.ProviderID).Row().Scan(&validations))
				require.Zero(t, validations, "read-only directory must not create real-provider mode evidence")
				require.Equal(t, uuid.Nil, model.CurrentVersionID)
				add.CustomModelID = "not-returned-by-directory"
				add.RequestID = uuid.New()
				_, err = catalogapp.NewProviderConfigs(store).AddModel(ctx, actor, connected.ProviderID, add)
				require.ErrorIs(t, err, catalogapp.ErrPresetConflict)

				var after time.Time
				require.NoError(t, database.Raw("SELECT last_tested_at FROM catalog.provider_credential WHERE id=?", credential).Scan(&after).Error)
				require.True(t, before.Equal(after))
			}
			state, err = onboarding.Read(ctx, actor, connected.ProviderID)
			require.NoError(t, err)
			require.Len(t, state.ReleaseReviews, quickModels)
			for _, review := range state.ReleaseReviews {
				for _, mode := range review.RequiredModes {
					catalogfixture.SeedReleaseModeEvidence(t, database, project, credential, review.ID, mode)
				}
			}
			enabled, err := onboarding.Activate(ctx, actor, connected.ProviderID, catalogapp.ActivateOnboardingInput{RequestID: uuid.New(), CheckID: accepted.CheckID, ExpectedRevision: state.Revision})
			require.NoError(t, err)
			require.Len(t, enabled.Models, quickModels)
			// These published candidates require an unsupported image token
			// meter; activation does not make them selectable.
			unsupportedImages := map[string]bool{
				"gpt-image-2.5-sunburst": true,
				"gpt-image-2.5-flare":    true,
				"gpt-image-2.6-sunburst": true,
				"gpt-image-2.6-flare":    true,
			}
			var expectedModels []uuid.UUID
			for _, model := range enabled.Models {
				if !unsupportedImages[model.ProviderModelID] {
					expectedModels = append(expectedModels, model.ID)
				}
			}
			var listedModels []uuid.UUID
			modelKey := ""
			query := catalogapp.ListModelsInput{ProjectID: project, Limit: 200}
			for {
				catalog, err := store.ListModelsForProject(ctx, actor, query)
				require.NoError(t, err)
				for _, m := range catalog.Models {
					if m.ProviderID == connected.ProviderID {
						listedModels = append(listedModels, m.ID)
						modelKey = m.Key
						require.Equal(t, domain.ModelActive, m.Status)
					}
				}
				if catalog.Next == nil {
					break
				}
				query.After = catalog.Next
			}
			require.ElementsMatch(t, expectedModels, listedModels)
			if slug == "volcengine-speech" {
				// Seed-Audio requires a real trial; a TTS credential check cannot publish it.
				var guarded int64
				require.NoError(t, database.Raw(`SELECT count(*) FROM catalog.model_profile m JOIN catalog.model_profile_version v ON v.id=m.current_version_id WHERE m.provider_id=? AND v.provider_model_id='seed-audio-1.0' AND m.status='disabled' AND m.active_release_id IS NULL`, connected.ProviderID).Scan(&guarded).Error)
				require.Equal(t, int64(1), guarded)
				quote, err := operationwire.ProvideOperationStore(database).CreateFreeQuote(ctx, actor, operationapp.CreateFreeQuoteInput{ProjectID: project, RequestID: uuid.NewString(), FreeQuoteItemInput: operationapp.FreeQuoteItemInput{ModelKey: modelKey, Capability: "audio.generate", Mode: "text2audio", Prompt: "你好", Params: json.RawMessage(`{}`), OutputCount: 1}})
				require.NoError(t, err)
				require.NotEqual(t, uuid.Nil, quote.OperationID)
			}
		})
	}
}
