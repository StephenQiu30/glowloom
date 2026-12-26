package aigateway_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
)

func TestConversationOperationNeedsOwnedAcceptedDraft(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	model := mediaModel(t, store, "image.generate", "provider_success_v1")
	version, mode := model.ID.String(), model.Modes[0]
	draft := prompt.Draft{
		SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{"output_count": float64(1)},
		LabelState: prompt.LabelState{HighWater: map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0}, Allocations: map[string]prompt.LabelAllocation{}},
		Document:   prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph", Content: []prompt.Inline{{Type: "text", Text: "窗边的  纸风车"}}}}},
		References: []prompt.Reference{},
	}
	drafts := promptwire.ProvideDraftStore(db, subjectwire.NewPromptSources)
	saved, err := drafts.SaveDraft(t.Context(), promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.New(), Draft: draft})
	require.NoError(t, err)
	source := prompt.InputSource{Kind: "prompt_draft", DraftID: saved.DraftID, Revision: saved.Revision}
	provider := providerFunc(func(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
		t.Error("receipt reads and admission must not dispatch")
		return domain.Receipt{}, domain.ErrUnavailable
	})
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: provider, Objects: fixtureMediaStorage(t, db)}, Authorize: fixtureAuthority}
	epoch := int64(0)
	quote, err := creation.Quote(t.Context(), actor, project, "conversation-record", operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch})
	require.NoError(t, err)
	scope := agentdomain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	read := agentwire.NewBoundary(db, nil).ConversationOperation
	_, err = read(t.Context(), scope, quote.OperationID)
	require.ErrorIs(t, err, agentdomain.ErrNotFound, "a quote is not a creation")
	require.NotNil(t, quote.ConfirmKey)
	_, err = creation.Confirm(t.Context(), actor, project, quote.OperationID, quote.ConfirmKey.String())
	require.NoError(t, err)
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
		record, err := agentwire.NewBoundary(tx, nil).ConversationOperation(t.Context(), scope, quote.OperationID)
		require.NoError(t, err)
		require.Equal(t, "image", record.CreationType)
		require.Equal(t, "窗边的 纸风车", record.Title)
		require.False(t, record.AcceptedAt.IsZero())
		settled, err := agentwire.NewBoundary(tx, nil).ConversationOperationsSettled(t.Context(), scope, []uuid.UUID{quote.OperationID})
		require.NoError(t, err)
		require.False(t, settled, "an accepted request is still in flight")
		return nil
	}))
	for _, key := range []string{"actor", "scope", "project"} {
		wrong := scope
		switch key {
		case "actor":
			wrong.ActorID = uuid.New()
		case "scope":
			wrong.ScopeID = uuid.New()
		case "project":
			wrong.ProjectID = uuid.New()
		}
		_, err = read(t.Context(), wrong, quote.OperationID)
		require.ErrorIs(t, err, agentdomain.ErrNotFound, key)
	}
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE id=?", quote.OperationID).Row().Scan(&count))
	require.Equal(t, 1, count)
	// Simulate the gateway's terminal states inside a rolled-back fixture only.
	for _, state := range []string{"unknown", "released", "settled"} {
		t.Run(state, func(t *testing.T) {
			tx := db.Begin()
			require.NoError(t, tx.Error)
			defer tx.Rollback()
			check := agentwire.NewBoundary(tx, nil).ConversationOperationsSettled
			require.NoError(t, tx.Exec("UPDATE ai.request SET state=? WHERE id=?", state, quote.OperationID).Error)
			ok, err := check(t.Context(), scope, []uuid.UUID{quote.OperationID})
			require.NoError(t, err)
			require.Equal(t, state != "unknown", ok, state)
			other := scope
			other.ActorID = uuid.New()
			ok, err = check(t.Context(), other, []uuid.UUID{quote.OperationID})
			require.NoError(t, err)
			require.False(t, ok)
			ok, err = check(t.Context(), scope, []uuid.UUID{quote.OperationID, uuid.New()})
			require.NoError(t, err)
			require.False(t, ok)
		})
	}
}
