package operation_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/catalogfixture"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/managed"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/providerhttp"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

type editorWireTransport func(*http.Request) (*http.Response, error)

func (f editorWireTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type editorMediaSigner struct{}

func (editorMediaSigner) SignProjectMedia(_ context.Context, object operationapp.ProjectMediaObject, _ time.Duration) (operationapp.ProviderReference, error) {
	if object.LocationID == nil || object.ProfileID == "" || object.Bucket == "" {
		return operationapp.ProviderReference{}, operationapp.ErrWorkflowInputNotReady
	}
	return operationapp.ProviderReference{Role: object.Role, MediaKind: object.Kind, URL: "https://editor-fixture.invalid/" + object.Key}, nil
}

// This uses real stores, compiler, dispatch guard and HTTP serialization, with
// an in-memory transport. It is not evidence of a live supplier or image quality.
func TestEditorSavedReferencesReachManagedWireOnce(t *testing.T) {
	db := operationStoreDB(t)
	f := seedManagedFixture(t, db)
	actor, project := operationStoreProject(t, db)
	version, mode := f.identity.ModelProfileVersionID.String(), "image2image"
	require.NoError(t, db.Exec(`UPDATE workspace.project SET allow_overseas_models=true WHERE id=?`, project).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.capability SET modes=array_append(modes,'image2image'),input_roles=ARRAY['prompt','reference_image'] WHERE key='image.generate' AND NOT ('image2image'=ANY(modes))`).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile_version SET modes=ARRAY['image2image'],queue='provider',limits='{"max_outputs":1,"roles":{"reference_image":{"types":["image"],"max_count":4,"max_bytes":1000}}}' WHERE id=?`, f.identity.ModelProfileVersionID).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.price_rule_version SET rule='{"base_micros":1}' WHERE id=?`, f.identity.PriceRuleVersionID).Error)
	draft := promptdomain.Draft{
		SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{},
		LabelState: promptdomain.LabelState{
			HighWater: map[string]int64{"image": 2, "video": 0, "audio": 0, "subject": 0},
			Allocations: map[string]promptdomain.LabelAllocation{
				"a": {LabelKind: "image", Ordinal: 1},
				"b": {LabelKind: "image", Ordinal: 2},
			},
		},
		Document: promptdomain.Document{Type: "doc", Content: []promptdomain.Paragraph{{
			Type: "paragraph", Content: []promptdomain.Inline{
				{Type: "text", Text: "使用"},
				{Type: "reference", Attrs: &promptdomain.ReferenceAttrs{ReferenceID: "b"}},
				{Type: "reference", Attrs: &promptdomain.ReferenceAttrs{ReferenceID: "a"}},
				{Type: "reference", Attrs: &promptdomain.ReferenceAttrs{ReferenceID: "b"}},
			},
		}}},
	}
	keys := []string{}
	for index, ref := range []string{"b", "a"} {
		asset := uuid.New()
		key := "projects/" + project.String() + "/" + asset.String() + ".png"
		keys = append(keys, key)
		require.NoError(t, db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,file_name,mime_type,byte_size,sha256,moderation_status,object_location_id) VALUES(?,?,'image','upload','ready',?,'reference.png','image/png',50,repeat('a',64),'passed',?)`, asset, project, key, businessFixtureLocation(t, db, key)).Error)
		require.NoError(t, db.Exec(`UPDATE media.object_location l SET sha256=a.sha256,byte_size=a.byte_size,mime_type=a.mime_type FROM media.media_asset a WHERE a.object_location_id=l.id AND a.id=?`, asset).Error)
		draft.References = append(draft.References, promptdomain.Reference{ID: ref, BindingGeneration: 1, MediaKind: "image", Role: "reference_image", Order: index, Source: promptdomain.ReferenceSource{Kind: "media", SourceID: asset.String(), SourceVersion: "1"}})
	}
	saved, err := editorDraftStore(db).SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	store := editorOperationStore(db).WithProjectMedia(func(*gorm.DB) operationapp.ProjectMediaSigner { return editorMediaSigner{} })
	epoch := int64(0)
	fundOperationProject(t, db, project)
	require.NoError(t, db.Exec(`UPDATE billing.budget SET limit_micros=? WHERE project_id=?`, 100*billingdomain.MicrosPerCredit, project).Error)
	seedFixtureProcurement(t, db, f.identity.PriceRuleVersionID, f.identity.ModelProfileVersionID)
	seedEditorReleaseAvailability(t, db, f)
	source := promptdomain.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	input := operationapp.CreateFreeQuoteInput{ProjectID: project, RequestID: uuid.NewString(), FreeQuoteItemInput: operationapp.FreeQuoteItemInput{InputSource: &source, ExpectedSubmissionEpoch: &epoch}}
	quote, err := store.CreateFreeQuote(t.Context(), actor, input)
	require.NoError(t, err)
	require.Equal(t, "使用[图片2][图片1][图片2]", quote.FinalPrompt)
	require.Equal(t, promptdomain.CompilerVersion, quote.CompilerVersion)
	require.Equal(t, []promptdomain.ReferenceMapping{
		{ReferenceID: "b", Label: "图片2", Role: "reference_image", MediaSeqNos: []int{1}},
		{ReferenceID: "a", Label: "图片1", Role: "reference_image", MediaSeqNos: []int{2}},
	}, quote.ReferenceMapping)
	_, err = store.ConfirmSingleQuote(t.Context(), actor, operationapp.ConfirmSingleQuoteInput{ProjectID: project, OperationID: quote.OperationID, RequestID: quote.ConfirmKey.String()})
	require.NoError(t, err)
	// Later edits and mode changes must not alter the accepted operation input.
	draft.Document.Content[0].Content[0].Text = "确认后的新意图"
	nextMode := "text2image"
	draft.Mode = &nextMode
	draft.References[0], draft.References[1] = draft.References[1], draft.References[0]
	draft.References[0].Order, draft.References[1].Order = 0, 1
	_, err = editorDraftStore(db).SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, DraftID: saved.DraftID, ExpectedRevision: saved.Revision, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	replayedQuote, err := store.CreateFreeQuote(t.Context(), actor, input)
	require.NoError(t, err)
	require.Equal(t, quote.OperationID, replayedQuote.OperationID)
	require.Equal(t, quote.FinalPrompt, replayedQuote.FinalPrompt)
	require.Equal(t, quote.CompilerVersion, replayedQuote.CompilerVersion)
	require.Equal(t, quote.ReferenceMapping, replayedQuote.ReferenceMapping)
	requestKey := "lv-" + quote.OperationID.String()
	_, err = store.TransitionWorkflowOperation(t.Context(), operationapp.TransitionInput{OperationID: quote.OperationID, From: []operationdomain.Status{operationdomain.StatusConfirmed}, To: operationdomain.StatusSubmitting, ProviderRequestKey: &requestKey})
	require.NoError(t, err)
	require.NoError(t, store.BeginProviderCall(t.Context(), operationapp.BeginProviderCallInput{OperationID: quote.OperationID, Action: "submit", Attempt: 1, DispatchRequired: true}))
	var encoded bytes.Buffer
	require.NoError(t, png.Encode(&encoded, image.NewNRGBA(image.Rect(0, 0, 1, 1))))
	response, err := json.Marshal(map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(encoded.Bytes()), "media_type": "image/png"}}})
	require.NoError(t, err)
	calls := 0
	client := providerhttp.NewClient(&http.Client{Transport: editorWireTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		var payload struct {
			Prompt     string `json:"prompt"`
			References []struct {
				Type  string            `json:"type"`
				Image map[string]string `json:"image_url"`
			} `json:"input_references"`
		}
		require.Equal(t, "/api/v1/images", r.URL.Path)
		require.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		require.Equal(t, quote.FinalPrompt, payload.Prompt)
		require.Len(t, payload.References, 2)
		for index, ref := range payload.References {
			require.Equal(t, "image_url", ref.Type)
			require.Equal(t, "https://editor-fixture.invalid/"+keys[index], ref.Image["url"])
		}
		return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(string(response)))}, nil
	})})
	results := operationapp.NewManagedResults(&stageTestObjects{entries: map[string]stageTestObject{}}, store)
	worker := managed.NewActivities(store, fixtureUnsealer{}, client, results, nil)
	progress, err := worker.Step(t.Context(), operationapp.ManagedStep{OperationID: quote.OperationID, Action: "submit"})
	require.NoError(t, err)
	require.EqualValues(t, "succeeded", progress.State)
	replay, err := worker.Step(t.Context(), operationapp.ManagedStep{OperationID: quote.OperationID, Action: "submit"})
	require.NoError(t, err)
	require.Equal(t, progress, replay)
	require.Equal(t, 1, calls)
}

func TestOpenAIEditorKeepsActiveReleaseAndRejectsUnpublishedDraft(t *testing.T) {
	db := operationStoreDB(t)
	f := seedManagedFixture(t, db)
	actor, project := operationStoreProject(t, db)
	require.NoError(t, db.Exec(`UPDATE workspace.project SET allow_overseas_models=true WHERE id=?`, project).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.provider SET adapter_key='openai',current_config_version_id=? WHERE id=?`, f.config, f.provider).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.provider_config_version SET preset_version_id='6da07a11-0000-4000-8000-000000000009',config=(SELECT payload->'config' FROM catalog.provider_preset_version WHERE id='6da07a11-0000-4000-8000-000000000009') WHERE id=?`, f.config).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile_version SET provider_model_id='gpt-image-1',modes=ARRAY['text2image'],supports_query=false,queue='provider',limits='{"max_outputs":1}',param_schema='[]' WHERE id=?`, f.identity.ModelProfileVersionID).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile SET capability='image.generate',current_version_id=NULL WHERE active_release_id=?`, f.release).Error)
	version, mode := f.identity.ModelProfileVersionID.String(), "text2image"
	draft, err := promptdomain.DecodeDraft([]byte(`{"schemaVersion":1,"document":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"测试OpenAI冻结发布"}]}]},"references":[],"modelVersion":null,"mode":null,"params":{},"labelState":{"highWater":{"image":0,"video":0,"audio":0,"subject":0},"allocations":{}}}`))
	require.NoError(t, err)
	draft.ModelVersion = &version
	draft.Mode = &mode
	saved, err := editorDraftStore(db).SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	source := promptdomain.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	epoch := int64(0)
	store := editorOperationStore(db).WithProjectMedia(func(*gorm.DB) operationapp.ProjectMediaSigner { return editorMediaSigner{} })
	fundOperationProject(t, db, project)
	require.NoError(t, db.Exec(`UPDATE billing.budget SET limit_micros=? WHERE project_id=?`, 100*billingdomain.MicrosPerCredit, project).Error)
	seedFixtureProcurement(t, db, f.identity.PriceRuleVersionID, f.identity.ModelProfileVersionID)
	seedEditorReleaseAvailability(t, db, f)
	// Saving a new model draft keeps the active release executable. The draft
	// itself cannot be quoted before explicit activation and verification.
	draftVersion := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO catalog.model_profile_version
 (id,model_profile_id,version_no,provider_model_id,modes,limits,param_schema,supports_query,supports_cancel,supports_callback,expected_max_ms,moderation,queue)
 SELECT ?,model_profile_id,version_no+1,provider_model_id,modes,limits,param_schema,supports_query,supports_cancel,supports_callback,expected_max_ms,moderation,queue
 FROM catalog.model_profile_version WHERE id=?`, draftVersion, f.identity.ModelProfileVersionID).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile SET current_version_id=? WHERE active_release_id=?`, draftVersion, f.release).Error)
	newVersion := draftVersion.String()
	draft.ModelVersion = &newVersion
	unpublished, err := editorDraftStore(db).SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	unpublishedSource := promptdomain.InputSource{Kind: "prompt_draft", DraftID: unpublished.DraftID, Revision: unpublished.Revision}
	_, unavailable := store.CreateFreeQuote(t.Context(), actor, operationapp.CreateFreeQuoteInput{ProjectID: project, RequestID: uuid.NewString(), FreeQuoteItemInput: operationapp.FreeQuoteItemInput{InputSource: &unpublishedSource, ExpectedSubmissionEpoch: &epoch}})
	require.ErrorIs(t, unavailable, operationapp.ErrFreeQuoteModelMissing)
	quote, err := store.CreateFreeQuote(t.Context(), actor, operationapp.CreateFreeQuoteInput{ProjectID: project, RequestID: uuid.NewString(), FreeQuoteItemInput: operationapp.FreeQuoteItemInput{InputSource: &source, ExpectedSubmissionEpoch: &epoch}})
	require.NoError(t, err)
	require.NotEqual(t, uuid.Nil, quote.OperationID)
	_, err = store.ConfirmSingleQuote(t.Context(), actor, operationapp.ConfirmSingleQuoteInput{ProjectID: project, OperationID: quote.OperationID, RequestID: quote.ConfirmKey.String()})
	require.NoError(t, err)
	var frozen struct {
		ModelProfileVersionID uuid.UUID
		ReleaseID             uuid.UUID
	}
	require.NoError(t, db.Raw(`SELECT o.model_profile_version_id,b.release_id FROM operation.operation o JOIN operation.provider_binding b ON b.operation_id=o.id WHERE o.id=?`, quote.OperationID).Scan(&frozen).Error)
	require.Equal(t, f.identity.ModelProfileVersionID, frozen.ModelProfileVersionID)
	require.Equal(t, f.release, frozen.ReleaseID)
}

// seedEditorReleaseAvailability supplies explicit synthetic validation evidence
// after each test has finished changing the model contract.
func seedEditorReleaseAvailability(t *testing.T, db *gorm.DB, f managedFixture) {
	t.Helper()
	require.NoError(t, db.Exec(`UPDATE catalog.provider SET current_config_version_id=? WHERE id=?`, f.config, f.provider).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile SET current_version_id=? WHERE active_release_id=?`, f.identity.ModelProfileVersionID, f.release).Error)
	require.NoError(t, db.Exec(`UPDATE catalog.model_profile_version SET queue='provider',moderation='provider',supports_query=false,supports_cancel=false,supports_callback=false WHERE id=?`, f.identity.ModelProfileVersionID).Error)
	var row struct {
		ProjectID uuid.UUID
		Modes     []byte
	}
	require.NoError(t, db.Raw(`SELECT o.project_id,to_jsonb(v.modes) AS modes FROM operation.operation o JOIN catalog.model_profile_version v ON v.id=? WHERE o.id=?`, f.identity.ModelProfileVersionID, f.identity.OperationID).Scan(&row).Error)
	var modes []string
	require.NoError(t, json.Unmarshal(row.Modes, &modes))
	catalogfixture.SeedValidationEvidence(t, db, row.ProjectID, f.release, f.credential, modes...)
}
