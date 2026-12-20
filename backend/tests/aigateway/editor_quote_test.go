package aigateway_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
)

func TestEditorDraftRecoveryAfterEditDoesNotAuthorizeConfirmation(t *testing.T) {
	db, _, model, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	version, mode := model.ID.String(), "text_to_text"
	draft := prompt.Draft{
		SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{"max_tokens": float64(100)},
		Document:   prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph", Content: []prompt.Inline{{Type: "text", Text: "frozen input"}}}}},
		References: []prompt.Reference{},
		LabelState: prompt.LabelState{
			HighWater:   map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0},
			Allocations: map[string]prompt.LabelAllocation{},
		},
	}
	drafts := promptwire.ProvideDraftStore(db, subjectwire.NewPromptSources)
	promptActor := promptwire.ActorFromPrincipal(actor)
	saved, err := drafts.SaveDraft(t.Context(), promptActor, promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	provider := providerFunc(func(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
		t.Error("confirmation should not call the provider")
		return domain.Receipt{}, domain.ErrUnavailable
	})
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: provider}, Authorize: fixtureAuthority}
	source := prompt.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	epoch := int64(0)
	quote, err := creation.Quote(t.Context(), actor, project, "editor-before-edit", operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch})
	require.NoError(t, err)
	require.NotNil(t, quote.ConfirmKey)
	draft.Document.Content[0].Content[0].Text = "new saved input"
	_, err = drafts.SaveDraft(t.Context(), promptActor, promptapp.DraftWrite{ProjectID: project, DraftID: saved.DraftID, ExpectedRevision: saved.Revision, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)

	engine := gin.New()
	gatewayfixture.WithDirectCreationAdmission(creation).RegisterCreation(engine.Group("/api", func(c *gin.Context) { c.Set("principal", actor) }))
	path := "/api/projects/" + project.String() + "/prompt-submissions/current?owner_kind=prompt_draft&draft_id=" + saved.DraftID.String()
	res := httptest.NewRecorder()
	engine.ServeHTTP(res, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil))
	require.Equal(t, http.StatusOK, res.Code, res.Body.String())
	require.Equal(t, "private, no-store", res.Header().Get("Cache-Control"))
	var current operationapp.SubmissionCurrent
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &current))
	require.NotNil(t, current.Submission)
	require.Equal(t, quote.OperationID, current.Submission.OperationID)
	require.NotNil(t, current.Submission.Quote)
	require.Equal(t, "frozen input", current.Submission.Quote.FinalPrompt)
	confirm := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/operations/"+quote.OperationID.String()+"/confirm",
		strings.NewReader(`{"project_id":"`+project.String()+`"}`))
	confirm.Header.Set("Content-Type", "application/json")
	confirm.Header.Set("Idempotency-Key", quote.ConfirmKey.String())
	res = httptest.NewRecorder()
	engine.ServeHTTP(res, confirm)
	require.Equal(t, http.StatusConflict, res.Code, res.Body.String())
	var problem httpapi.Problem
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &problem))
	require.Equal(t, "canvas_revision_conflict", problem.Code)
	var queuedOrHeld int64
	require.NoError(t, db.Raw(`SELECT (SELECT count(*) FROM ai.hold WHERE request_id=?) +
		(SELECT count(*) FROM ai.job WHERE request_id=?)`, quote.OperationID, quote.OperationID).Row().Scan(&queuedOrHeld))
	require.Zero(t, queuedOrHeld)
}

func TestSavedEditorQuoteFreezesMediaInCompilerOrder(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	objects := fixtureMediaStorage(t, db)
	model := mediaModel(t, store, "image.generate", "provider_success_v1")
	version, mode := model.ID.String(), model.Modes[0]
	draft := prompt.Draft{
		SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{"output_count": float64(1)},
		LabelState: prompt.LabelState{
			HighWater:   map[string]int64{"image": 2, "video": 0, "audio": 0, "subject": 0},
			Allocations: map[string]prompt.LabelAllocation{"a": {LabelKind: "image", Ordinal: 1}, "b": {LabelKind: "image", Ordinal: 2}},
		},
		Document: prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph", Content: []prompt.Inline{
			{Type: "text", Text: "顺序"},
			{Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: "b"}},
			{Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: "a"}},
			{Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: "b"}},
		}}}},
	}
	var refs []domain.Reference
	for index, id := range []string{"b", "a"} {
		asset, location := uuid.New(), uuid.New()
		key := "projects/" + project.String() + "/" + asset.String() + ".png"
		sha := strings.Repeat(strconv.Itoa(index+1), 64)
		require.NoError(t, db.Exec(`INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type)
			VALUES(?,'ai-delivery-fixture','ai-delivery-fixture-1250000000',?,'accepted',50,?,'image/png')`, location, key, sha).Error)
		require.NoError(t, db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,file_name,mime_type,byte_size,sha256,moderation_status,object_location_id,revision)
			VALUES(?,?,'image','upload','ready',?,'editor.png','image/png',50,?,'passed',?,?)`, asset, project, key, sha, location, index+1).Error)
		draft.References = append(draft.References, prompt.Reference{
			ID: id, BindingGeneration: 1, MediaKind: "image", Role: "reference", Order: index,
			Source: prompt.ReferenceSource{Kind: "media", SourceID: asset.String(), SourceVersion: strconv.Itoa(index + 1)},
		})
		refs = append(refs, domain.Reference{ID: asset, Role: "reference", Version: sha, AssetRevision: int64(index + 1)})
	}
	drafts := promptwire.ProvideDraftStore(db, subjectwire.NewPromptSources)
	saved, err := drafts.SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Objects: objects}, Authorize: fixtureAuthority}
	source := prompt.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	epoch := int64(0)
	var location uuid.UUID
	require.NoError(t, db.Raw("SELECT object_location_id FROM media.media_asset WHERE id=?", refs[0].ID).Row().Scan(&location))
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='present' WHERE id=?", location).Error)
	_, err = creation.Quote(t.Context(), actor, project, "editor-media-present", operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch})
	require.ErrorIs(t, err, domain.ErrForbidden, "provider input requires an accepted location")
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='accepted',sha256=repeat('e',64) WHERE id=?", location).Error)
	_, err = creation.Quote(t.Context(), actor, project, "editor-media-hash-drift", operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch})
	require.ErrorIs(t, err, domain.ErrForbidden, "provider input requires matching asset and location digests")
	require.NoError(t, db.Exec("UPDATE media.object_location SET sha256=? WHERE id=?", refs[0].Version, location).Error)
	_, err = pgmedia.NewStore(db).LockProviderInputAsset(t.Context(), refs[0].ID, &project)
	require.ErrorIs(t, err, media.ErrUnavailable, "provider input locks require a caller-owned transaction")
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
		other := uuid.New()
		_, err := pgmedia.NewStore(tx).LockProviderInputAsset(t.Context(), refs[0].ID, &other)
		require.ErrorIs(t, err, media.ErrNotFound)
		fact, err := pgmedia.NewStore(tx).LockProviderInputAsset(t.Context(), refs[0].ID, &project)
		require.NoError(t, err)
		require.Equal(t, location, fact.LocationID)
		require.Equal(t, refs[0].Version, fact.SHA256)
		var ignored uuid.UUID
		require.ErrorContains(t, db.Raw("SELECT id FROM media.media_asset WHERE id=? FOR UPDATE NOWAIT", refs[0].ID).Row().Scan(&ignored), "55P03")
		require.ErrorContains(t, db.Raw("SELECT id FROM media.object_location WHERE id=? FOR UPDATE NOWAIT", location).Row().Scan(&ignored), "55P03")
		return nil
	}))
	quote, err := creation.Quote(t.Context(), actor, project, "editor-media-quote", operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch})
	require.NoError(t, err)
	require.Equal(t, "顺序[图片2][图片1][图片2]", quote.FinalPrompt)
	require.Equal(t, []prompt.ReferenceMapping{
		{ReferenceID: "b", Label: "图片2", Role: "reference", MediaSeqNos: []int{1}},
		{ReferenceID: "a", Label: "图片1", Role: "reference", MediaSeqNos: []int{2}},
	}, quote.ReferenceMapping)
	var raw []byte
	require.NoError(t, db.Raw("SELECT contract->'Raw' FROM ai.quote WHERE id=?", quote.OperationID).Row().Scan(&raw))
	var frozen domain.MediaInput
	require.NoError(t, json.Unmarshal(raw, &frozen))
	require.Equal(t, quote.FinalPrompt, frozen.Prompt)
	require.Equal(t, refs, frozen.References)
	require.EqualValues(t, 1, frozen.OutputCount)
	require.Empty(t, frozen.Params)
}
