package aigateway_test

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
)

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
		require.NoError(t, db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,file_name,mime_type,byte_size,sha256,moderation_status,object_location_id)
			VALUES(?,?,'image','upload','ready',?,'editor.png','image/png',50,?,'passed',?)`, asset, project, key, sha, location).Error)
		draft.References = append(draft.References, prompt.Reference{
			ID: id, BindingGeneration: 1, MediaKind: "image", Role: "reference", Order: index,
			Source: prompt.ReferenceSource{Kind: "media", SourceID: asset.String(), SourceVersion: "1"},
		})
		refs = append(refs, domain.Reference{ID: asset, Role: "reference", Version: sha})
	}
	drafts := promptwire.ProvideDraftStore(db, subjectwire.NewPromptSources)
	saved, err := drafts.SaveDraft(t.Context(), promptapp.Actor{
		ID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, SessionID: actor.SessionID, CredentialEpoch: actor.CredentialEpoch,
	}, promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Objects: objects}, Authorize: fixtureAuthority}
	source := prompt.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	epoch := int64(0)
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
