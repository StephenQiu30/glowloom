package agentbusiness_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
)

func TestSelectedMediaBatchRechecksEveryImageBeforeApproval(t *testing.T) {
	db, b, router, actor, base := realCanvasBoundary(t)
	ledger := newCostGateway(t, db, base.Scope, base.RootRunID)
	model := gatewayfixture.FrameVideoModel(t, ledger.store)
	b.WithGateway(&aigateway.Runtime{DB: db, Provider: unsentBatchProvider{t}})
	first, _, _ := imageFixture(t, db, base)
	last, _, _ := imageFixture(t, db, base)
	other, _, _ := imageFixture(t, db, base)
	selection, err := json.Marshal(map[string]any{"media_pins": []map[string]any{
		{"sourceId": first, "sourceVersion": "1", "mediaKind": "image"},
		{"sourceId": last, "sourceVersion": "1", "mediaKind": "image"},
	}})
	require.NoError(t, err)
	a := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash(selection), Scope: base.Scope, BudgetMicros: 200 * creditMicros, ModelSelection: selection}
	require.NoError(t, b.Store.AdmitRun(t.Context(), a))
	g, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: a.RootRunID, SubmissionID: a.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	quote := func(start, end uuid.UUID) map[string]any {
		return map[string]any{"model_key": model.Name, "capability": "video.generate", "mode": "image2video", "prompt": "原始画面", "params": map[string]any{"duration": 4, "ratio": "16:9", "resolution": "720p"}, "media_inputs": []map[string]any{
			{"media_asset_id": start, "role": "first_frame"}, {"media_asset_id": end, "role": "last_frame"},
		}}
	}
	status, _, msg := businessToolRequest(t, router, g, "operation_quote", "substitute", quote(first, other))
	require.Equal(t, http.StatusNotFound, status, msg)
	status, single, msg := businessToolRequest(t, router, g, "operation_quote", "single", quote(last, first))
	require.Equal(t, http.StatusOK, status, msg)
	var op struct {
		ID uuid.UUID `json:"operation_id"`
	}
	require.NoError(t, json.Unmarshal(single.Result, &op))
	call, err := ledger.store.LoadQuote(t.Context(), g.Scope.ScopeID, op.ID)
	require.NoError(t, err)
	var native gateway.MediaInput
	require.NoError(t, json.Unmarshal(call.Raw, &native))
	require.Len(t, native.References, 2)
	for i, id := range []uuid.UUID{last, first} {
		require.Equal(t, id, native.References[i].ID)
		require.EqualValues(t, 1, native.References[i].AssetRevision)
	}
	batchInput := map[string]any{"items": []any{quote(first, last), quote(last, first)}}
	status, many, msg := businessToolRequest(t, router, g, "operation_batch_quote", "two", batchInput)
	require.Equal(t, http.StatusOK, status, msg)
	var batch struct {
		ID uuid.UUID `json:"batch_id"`
	}
	require.NoError(t, json.Unmarshal(many.Result, &batch))
	status, p, msg := businessToolRequest(t, router, g, "operation_batch_propose", "offer", map[string]any{"batch_id": batch.ID})
	require.Equal(t, http.StatusOK, status, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(p.Result, &proposal))
	edit := db.Exec("UPDATE media.media_asset SET revision=revision+1 WHERE id=?", last)
	require.NoError(t, edit.Error)
	require.EqualValues(t, 1, edit.RowsAffected)
	_, err = b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.ErrorIs(t, err, domain.ErrConflict)
	var admitted int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", g.RootRunID).Row().Scan(&admitted))
	require.Zero(t, admitted)
}
