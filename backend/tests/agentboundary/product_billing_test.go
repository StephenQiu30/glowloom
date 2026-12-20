package agentboundary_test

import (
	"context"
	"encoding/json"
	"os/exec"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
)

type packagingProvider struct {
	shotProvider
	inputs []gateway.MediaInput
}

func (p *packagingProvider) Send(ctx context.Context, d gatewayapp.Dispatch, emit func(json.RawMessage) error) (gateway.Receipt, error) {
	var in gateway.MediaInput
	if err := json.Unmarshal(d.Call.Raw, &in); err != nil {
		return gateway.Receipt{}, err
	}
	p.inputs = append(p.inputs, in)
	return p.shotProvider.Send(ctx, d, emit)
}

// Use the saved video composer and its exact input revision. Reopen the quote,
// confirm twice, then replay worker, archive and settlement in a new runtime.
func (s *productStudio) produceTake(t *testing.T, videoID uuid.UUID) (uuid.UUID, int64) {
	t.Helper()
	actor := s.actor
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: s.project}
	ledger, _ := agentfixture.FundTextModel(t, s.admin, scope, uuid.New())
	model := gatewayfixture.ReferenceVideoModel(t, ledger)
	provider := &packagingProvider{}
	body, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=yellow:s=1280x720:r=24", "-t", "4", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	require.NoError(t, err)
	provider.media = body
	open := func() aigateway.Creation {
		return aigateway.Creation{Runtime: &aigateway.Runtime{DB: s.admin, Objects: s.registry, Provider: provider, ResultDownloads: provider}}
	}
	video := episodeNode(t, s.state(t), videoID)
	key := model.ID.String()
	mode := "omni_reference"
	draft := *video.Config.Draft
	composer := *draft.Composer
	composer.ModelVersion = &key
	composer.Mode = &mode
	composer.Params = map[string]any{"duration": 4}
	draft.Composer = &composer
	edit := canvasfixture.Field(videoID, []string{"config", "draft"}, map[string]any{"draft": draft})
	yes := true
	edit.ExpectedExists = &yes
	edit.Expected, err = json.Marshal(map[string]any{"draft": video.Config.Draft})
	require.NoError(t, err)
	_, err = canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.actor, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{edit}})
	require.NoError(t, err)
	state := s.state(t)
	node := episodeNode(t, state, videoID)
	epoch := int64(0)
	source := &prompt.InputSource{Kind: "canvas_input", CanvasID: s.canvas, NodeID: videoID, CanvasRevision: state.CommandDocument.Revision, InputRevision: node.InputRevision}
	require.True(t, source.Valid(), "%+v", source)
	q := operationhttp.QuoteItemRequest{InputSource: source, ExpectedSubmissionEpoch: &epoch}
	request := uuid.NewString()
	quote, err := open().Quote(t.Context(), actor, s.project, request, q)
	require.NoError(t, err)
	require.NotNil(t, quote.ConfirmKey)
	replay, err := open().Quote(t.Context(), actor, s.project, request, q)
	require.NoError(t, err)
	require.Equal(t, quote.OperationID, replay.OperationID)
	require.Contains(t, quote.FinalPrompt, "朱红礼盒")
	require.NotContains(t, quote.FinalPrompt, "IX-8876")
	require.Empty(t, provider.inputs)
	// A new media revision can withdraw consent without changing the bytes.
	// Simulate it transactionally, then roll back only this hypothetical edit.
	func() {
		tx := s.admin.WithContext(t.Context()).Begin()
		require.NoError(t, tx.Error)
		defer tx.Rollback()
		require.NoError(t, tx.Exec("UPDATE media.media_asset SET revision=revision+1 WHERE id=?", s.images[1]).Error)
		trial := open()
		trial.Runtime.DB = tx
		_, e := trial.Confirm(t.Context(), actor, s.project, quote.OperationID, quote.ConfirmKey.String())
		require.ErrorIs(t, e, prompt.ErrReferenceUnavailable, "stale packaging approval must be rejected")
		var n int64
		require.NoError(t, tx.Raw("SELECT count(*) FROM ai.request WHERE id=?", quote.OperationID).Row().Scan(&n))
		require.Zero(t, n)
	}()
	for range 2 {
		_, err = open().Confirm(t.Context(), actor, s.project, quote.OperationID, quote.ConfirmKey.String())
		require.NoError(t, err)
	}
	for range 2 {
		creation := open()
		_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: quote.OperationID.String()})
		require.NoError(t, err)
		require.NoError(t, creation.Runtime.Deliver(t.Context(), quote.OperationID))
		handlers := map[string]taskruntime.Handler{}
		creation.Runtime.RegisterWorker(handlers)
		_, err = handlers["ai.settle"](t.Context(), taskruntime.Job{Kind: "ai.settle", BusinessID: quote.OperationID.String()})
		require.NoError(t, err)
	}
	require.Equal(t, []uuid.UUID{quote.OperationID}, provider.sends)
	require.Len(t, provider.inputs, 1)
	require.Len(t, provider.inputs[0].References, 1)
	require.Equal(t, s.images[1], provider.inputs[0].References[0].ID)
	require.EqualValues(t, 1, provider.inputs[0].References[0].AssetRevision)
	record, err := ledger.Read(t.Context(), scope.ScopeID, quote.OperationID)
	require.NoError(t, err)
	require.Equal(t, "settled", record.State)
	require.EqualValues(t, 85, record.Charged)
	task, err := open().Task(t.Context(), actor, s.project, quote.OperationID)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 1)
	require.NotNil(t, task.Outputs[0].MediaAssetID)
	asset := *task.Outputs[0].MediaAssetID
	var revision int64
	require.NoError(t, s.admin.Raw("SELECT revision FROM media.media_asset WHERE id=? AND project_id=?", asset, s.project).Row().Scan(&revision))
	return asset, revision
}
