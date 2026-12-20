package agentbusiness_test

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestApprovedImageReferenceUsesOriginalOrderAndRechecksRevision(t *testing.T) {
	t.Run("two orders", func(t *testing.T) { checkImageSelection(t, false) })
	t.Run("two outputs", func(t *testing.T) { checkImageSelection(t, true) })
}

func approveImages(t *testing.T, b *agentwire.Boundary, router http.Handler, actor identity.Principal, g domain.Grant, model gateway.Model, count int) uuid.UUID {
	t.Helper()
	item := func(prompt string) map[string]any {
		return map[string]any{"model_key": model.Name, "capability": model.Capability, "mode": "text2image", "prompt": prompt, "output_count": count, "params": map[string]string{"size": "1K"}}
	}
	prefix, input := "operation_", item("两张图")
	if count == 1 {
		prefix, input = "operation_batch_", map[string]any{"items": []any{item("第一张"), item("第二张")}}
	}
	status, quote, msg := businessToolRequest(t, router, g, prefix+"quote", "images", input)
	require.Equal(t, http.StatusOK, status, msg)
	var target struct {
		ID        *uuid.UUID `json:"batch_id,omitempty"`
		Operation *uuid.UUID `json:"operation_id,omitempty"`
	}
	require.NoError(t, json.Unmarshal(quote.Result, &target))
	status, proposed, msg := businessToolRequest(t, router, g, prefix+"propose", "show", target)
	require.Equal(t, http.StatusOK, status, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
	var candidate struct {
		ID    uuid.UUID `json:"operation_id"`
		Items []struct {
			ID uuid.UUID `json:"operation_id"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &candidate))
	second := candidate.ID
	if count == 1 {
		require.Len(t, candidate.Items, 2)
		second = candidate.Items[1].ID
	}
	require.NotEqual(t, uuid.Nil, second)
	approval, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.NoError(t, err)
	g, err = b.Store.Quiesce(t.Context(), g.RootRunID, domain.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: approval.DecisionID, AuthorizationRevision: approval.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: domain.ContinuationID(g.RootRunID, approval.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	status, _, msg = businessToolRequest(t, router, g, prefix+"confirm", "buy", target)
	require.Equal(t, http.StatusOK, status, msg)
	return second
}

func followupGrant(t *testing.T, b *agentwire.Boundary, scope domain.Scope, sessionID uuid.UUID) domain.Grant {
	t.Helper()
	next := domain.Admission{RootRunID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte("第二张")), Scope: scope, BudgetMicros: 100 * creditMicros}
	next.SessionID = sessionID
	require.NoError(t, b.Store.AdmitRun(t.Context(), next))
	current, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: next.RootRunID, SubmissionID: next.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	return current
}

func checkImageSelection(t *testing.T, multiOutput bool) {
	t.Helper()
	db, b, router, actor, g := realCanvasBoundary(t, nil)
	objects := loopbackReceiptStorage(t, db)
	model := agentfixture.PublishImageModel(t, newCostGateway(t, db, g.Scope, g.RootRunID).store)
	count := 1
	if multiOutput {
		count = 2
	}
	provider := agentfixture.ImageReceipts(t, count)
	runtime := &aigateway.Runtime{DB: db, Objects: objects, Provider: provider}
	b.WithGateway(runtime)

	second := approveImages(t, b, router, actor, g, model, count)
	creation := aigateway.Creation{Runtime: runtime}
	_, err := creation.Execute(t.Context(), taskruntime.Job{BusinessID: second.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), second))
	require.Equal(t, 1, provider.Sends)

	var sessionID uuid.UUID
	require.NoError(t, db.Raw("SELECT session_id FROM agent_business.run_authorization WHERE root_run_id=?", g.RootRunID).Row().Scan(&sessionID))
	current := followupGrant(t, b, g.Scope, sessionID)
	status, only, msg := businessToolRequest(t, router, current, "operation_result_reference", "only-image", map[string]any{"position": 1, "require_unique": true})
	require.Equal(t, http.StatusOK, status, msg)
	require.JSONEq(t, `{"state":"ambiguous"}`, string(only.Result), "a single completed output out of two is not a single choice")
	status, first, msg := businessToolRequest(t, router, current, "operation_result_reference", "first", map[string]any{"position": 1})
	require.Equal(t, http.StatusOK, status, msg)
	if multiOutput {
		require.Contains(t, string(first.Result), `"matched"`)
	} else {
		require.JSONEq(t, `{"state":"unavailable"}`, string(first.Result))
	}
	status, picked, msg := businessToolRequest(t, router, current, "operation_result_reference", "second", map[string]any{"position": 2})
	require.Equal(t, http.StatusOK, status, msg)
	var choice struct {
		State     string          `json:"state"`
		Reference json.RawMessage `json:"reference"`
	}
	require.NoError(t, json.Unmarshal(picked.Result, &choice))
	require.Equal(t, "matched", choice.State)
	var ref struct {
		Asset     uuid.UUID `json:"media_asset_id"`
		Operation uuid.UUID `json:"operation_id"`
		Revision  int64     `json:"revision"`
		Sequence  int32     `json:"sequence"`
		Output    uuid.UUID `json:"output_id"`
	}
	require.NoError(t, json.Unmarshal(choice.Reference, &ref))
	require.Equal(t, second, ref.Operation)
	require.EqualValues(t, count-1, ref.Sequence)
	detail, err := creation.Task(t.Context(), actor, g.Scope.ProjectID, second)
	require.NoError(t, err)
	require.Len(t, detail.Outputs, count)
	for _, output := range detail.Outputs {
		if output.Sequence == ref.Sequence {
			require.Equal(t, output.ID, ref.Output)
		}
	}
	require.NotContains(t, string(first.Result), ref.Asset.String())
	require.Positive(t, ref.Revision)
	require.NotEqual(t, uuid.Nil, ref.Asset)
	use := map[string]any{"model_key": model.Name, "mode": "image2image", "capability": model.Capability, "prompt": "保留构图", "params": map[string]string{"size": "1K"}, "result_reference": choice.Reference, "media_inputs": []any{map[string]any{"media_asset_id": ref.Asset, "role": "reference_image"}}}
	status, replay, msg := businessToolRequest(t, router, current, "operation_result_reference", "second", map[string]any{"position": 2})
	require.Equal(t, http.StatusOK, status, msg)
	require.Equal(t, picked.ReceiptID, replay.ReceiptID)
	require.JSONEq(t, string(picked.Result), string(replay.Result))
	other := secondBatchRun(t, b, g)
	status, cross, msg := businessToolRequest(t, router, other, "operation_result_reference", "cross", map[string]any{"position": 2, "source_run_id": g.RootRunID})
	require.Equal(t, http.StatusOK, status, msg)
	require.JSONEq(t, `{"state":"unavailable"}`, string(cross.Result))
	require.NotContains(t, msg, ref.Asset.String())

	pending := followupGrant(t, b, g.Scope, sessionID)
	status, quoted, msg := businessToolRequest(t, router, pending, "operation_quote", "new-quote", use)
	require.Equal(t, http.StatusOK, status, msg)
	var target struct {
		ID uuid.UUID `json:"operation_id"`
	}
	require.NoError(t, json.Unmarshal(quoted.Result, &target))
	status, proposed, msg := businessToolRequest(t, router, pending, "operation_propose", "show", target)
	require.Equal(t, http.StatusOK, status, msg)
	var candidate domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &candidate))
	decide := func() (domain.Decision, error) {
		return b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, pending.RootRunID, domain.DecisionInput{
			RequestID: uuid.New(), Action: "approve", ProposalID: candidate.ProposalID, CandidateHash: candidate.CandidateHash, ExpectedAuthorizationRevision: candidate.AuthorizationRevision})
	}
	if !multiOutput {
		approval, err := decide()
		require.NoError(t, err)
		pending, err = b.Store.Quiesce(t.Context(), pending.RootRunID, domain.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: approval.DecisionID, AuthorizationRevision: approval.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: domain.ContinuationID(pending.RootRunID, approval.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
		require.NoError(t, err)
	}
	require.NoError(t, db.Exec("UPDATE media.media_asset SET revision=revision+1 WHERE id=?", ref.Asset).Error)
	if multiOutput {
		_, err := decide()
		require.ErrorIs(t, err, domain.ErrConflict)
	} else {
		status, _, msg = businessToolRequest(t, router, pending, "operation_confirm", "stale-confirm", target)
		require.Equal(t, http.StatusConflict, status, msg)
	}
	var requests int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE id=?", target.ID).Row().Scan(&requests))
	require.Zero(t, requests)
	status, _, msg = businessToolRequest(t, router, current, "operation_quote", "stale", use)
	require.Equal(t, http.StatusConflict, status, msg)
	status, _, msg = businessToolRequest(t, router, current, "operation_result_reference", "second", map[string]any{"position": 2})
	require.Equal(t, http.StatusConflict, status, msg)
	require.NotContains(t, msg, ref.Asset.String())
	_, err = b.Store.ReadCall(t.Context(), current.RootRunID, current.SubmissionID, picked.Call)
	require.ErrorIs(t, err, domain.ErrConflict)
	repeated := followupGrant(t, b, g.Scope, sessionID)
	approveImages(t, b, router, actor, repeated, model, count)
	later := followupGrant(t, b, g.Scope, sessionID)
	status, ambiguous, msg := businessToolRequest(t, router, later, "operation_result_reference", "multiple", map[string]any{"position": 2})
	require.Equal(t, http.StatusOK, status, msg)
	require.JSONEq(t, `{"state":"ambiguous"}`, string(ambiguous.Result))
	require.NotContains(t, msg, ref.Asset.String())
	status, specific, msg := businessToolRequest(t, router, later, "operation_result_reference", "explicit", map[string]any{"position": 2, "source_run_id": g.RootRunID})
	require.Equal(t, http.StatusOK, status, msg)
	require.Contains(t, string(specific.Result), ref.Asset.String())
	require.NoError(t, db.Exec("UPDATE media.media_asset SET is_delete=true WHERE id=?", ref.Asset).Error)
	status, gone, msg := businessToolRequest(t, router, current, "operation_result_reference", "reopen", map[string]any{"position": 2, "source_run_id": g.RootRunID})
	require.Equal(t, http.StatusOK, status, msg)
	require.JSONEq(t, `{"state":"unavailable"}`, string(gone.Result))
	require.NotContains(t, msg, ref.Asset.String())
	require.Equal(t, 1, provider.Sends)
}
