package agentbusiness_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
)

type unsentBatchProvider struct{ t *testing.T }

func (p unsentBatchProvider) Send(context.Context, gatewayapp.Dispatch, func(json.RawMessage) error) (gateway.Receipt, error) {
	p.t.Fatal("confirm must only enqueue")
	return gateway.Receipt{}, nil
}

func secondBatchRun(t *testing.T, b *agentwire.Boundary, g domain.Grant) domain.Grant {
	t.Helper()
	other := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte("other run")), Scope: g.Scope, BudgetMicros: g.AvailableMicros}
	require.NoError(t, b.Store.AdmitRun(t.Context(), other))
	otherGrant, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: other.RootRunID, SubmissionID: other.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	return otherGrant
}

func TestAgentBatchApprovalFreezesEveryListedOperationOnce(t *testing.T) {
	for _, scenario := range []string{"confirmed", "no_capacity", "closed_item"} {
		t.Run(scenario, func(t *testing.T) { verifyBatchApproval(t, scenario) })
	}
}
func verifyBatchApproval(t *testing.T, scenario string) {
	t.Helper()
	db, b, router, actor, g := realCanvasBoundary(t)
	ledger := newCostGateway(t, db, g.Scope, g.RootRunID)
	b.WithGateway(&aigateway.Runtime{DB: db, Provider: unsentBatchProvider{t}})
	items := []map[string]any{}
	for _, limit := range []int{2, 4} {
		items = append(items, map[string]any{"model_key": ledger.model.Name, "mode": "text_to_text", "prompt": "两集中的同一只铜铃", "params": map[string]int{"max_tokens": limit}})
	}
	status, quoted, msg := businessToolRequest(t, router, g, "operation_batch_quote", "quote", map[string]any{"items": items})
	require.Equal(t, 200, status, msg)
	var batch struct {
		BatchID uuid.UUID `json:"batch_id"`
	}
	require.NoError(t, json.Unmarshal(quoted.Result, &batch))
	require.NotEqual(t, uuid.Nil, batch.BatchID)
	input := map[string]any{"batch_id": batch.BatchID}
	otherGrant := secondBatchRun(t, b, g)
	status, _, msg = businessToolRequest(t, router, otherGrant, "operation_batch_propose", "foreign-batch", input)
	require.Equal(t, http.StatusNotFound, status, msg)
	status, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "early", input)
	require.Equal(t, 409, status, msg)
	status, proposed, msg := businessToolRequest(t, router, g, "operation_batch_propose", "proposal", input)
	require.Equal(t, 200, status, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
	var candidate struct {
		Kind  string `json:"kind"`
		Total int64  `json:"total_micros"`
		Items []struct {
			ID     uuid.UUID      `json:"operation_id"`
			Price  int64          `json:"quote_micros"`
			Prompt string         `json:"final_prompt"`
			Params map[string]int `json:"params"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &candidate))
	require.Equal(t, "operation_batch", candidate.Kind)
	require.Len(t, candidate.Items, 2)
	require.Equal(t, items[0]["prompt"], candidate.Items[0].Prompt)
	require.Equal(t, items[1]["prompt"], candidate.Items[1].Prompt)
	require.Equal(t, 2, candidate.Items[0].Params["max_tokens"])
	require.Equal(t, 4, candidate.Items[1].Params["max_tokens"])
	require.EqualValues(t, 6*creditMicros, candidate.Total)
	require.Equal(t, candidate.Items[0].Price+candidate.Items[1].Price, candidate.Total)
	require.Equal(t, candidate.Total, proposal.BudgetMicros)
	var holds int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", g.RootRunID).Scan(&holds).Error)
	require.Zero(t, holds)
	approved, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.NoError(t, err)
	g, err = b.Store.Quiesce(t.Context(), g.RootRunID, domain.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: approved.DecisionID, AuthorizationRevision: approved.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: domain.ContinuationID(g.RootRunID, approved.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	status, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "swap", map[string]any{"batch_id": uuid.New()})
	require.Equal(t, 409, status, msg)
	status, _, msg = businessToolRequest(t, router, g, "operation_confirm", "extract-item", map[string]any{"operation_id": candidate.Items[0].ID})
	require.Equal(t, 409, status, msg)
	status, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "drop", map[string]any{"batch_id": batch.BatchID, "exclude_operation_ids": []uuid.UUID{candidate.Items[0].ID}})
	require.Equal(t, 422, status, msg)
	lowCap := costCall(g, candidate.Total-1)
	lowCap.Input, err = json.Marshal(input)
	require.NoError(t, err)
	lowCap.Call.InputHash = domain.Hash(lowCap.Input)
	_, err = b.AtomicTool(t.Context(), "operation_batch_confirm", lowCap)
	require.ErrorIs(t, err, domain.ErrBudget)
	if scenario != "confirmed" {
		// Reject the whole approved set if even one quote is no longer available.
		var capacity int
		require.NoError(t, db.Raw("SELECT concurrency FROM ai.quota WHERE name IN (SELECT quota_group FROM ai.route WHERE model_id=?)", ledger.model.ID).Row().Scan(&capacity))
		setCapacity := func(limit int) {
			require.NoError(t, db.Exec("UPDATE ai.quota SET concurrency=? WHERE name IN (SELECT quota_group FROM ai.route WHERE model_id=?)", limit, ledger.model.ID).Error)
		}
		if scenario == "closed_item" {
			require.NoError(t, gatewaypg.CloseQuotedCreation(t.Context(), db, candidate.Items[1].ID))
		} else {
			setCapacity(1)
		}
		confirmRejected := func() domain.CallReceipt {
			t.Helper()
			status, receipt, msg := businessToolRequest(t, router, g, "operation_batch_confirm", "confirm", input)
			if scenario == "closed_item" {
				require.Equal(t, http.StatusConflict, status, msg)
				require.Contains(t, msg, "agent_revision_conflict")
				call := domain.CallIdentity{TaskID: "real-pg-task", CallID: "confirm", CheckpointID: "committed-boundary", Attempt: 1, ContractVersion: "v1", InputHash: lowCap.Call.InputHash}
				stored, e := b.Store.ReadCall(t.Context(), g.RootRunID, g.SubmissionID, call)
				require.NoError(t, e)
				require.JSONEq(t, `{"code":"operation_not_admitted","reason":"agent_revision_conflict"}`, string(stored.Result))
				return stored
			}
			require.Equal(t, http.StatusOK, status, msg)
			require.JSONEq(t, `{"code":"operation_not_admitted"}`, string(receipt.Result))
			return receipt
		}
		rejected := confirmRejected()
		require.Equal(t, domain.CallStatusFailed, rejected.Status)
		require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", g.RootRunID).Scan(&holds).Error)
		require.Zero(t, holds)
		require.NoError(t, db.Raw("SELECT count(*) FROM ai.batch_decision WHERE batch_id=?", batch.BatchID).Scan(&holds).Error)
		require.Zero(t, holds)
		if scenario == "no_capacity" {
			setCapacity(capacity)
		}
		replay := confirmRejected()
		require.Equal(t, rejected.ReceiptID, replay.ReceiptID)
		require.Equal(t, domain.CallStatusFailed, replay.Status)
		require.JSONEq(t, string(rejected.Result), string(replay.Result))
		status, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "changed-after-failure", input)
		require.Equal(t, http.StatusConflict, status, msg)
		require.Contains(t, msg, "agent_authorization_blocked")
		require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", g.RootRunID).Scan(&holds).Error)
		require.Zero(t, holds)
		snapshot, err := b.Store.CostSnapshot(t.Context(), g.RootRunID)
		require.NoError(t, err)
		require.Zero(t, snapshot.PendingCommitment)
		return
	}
	status, confirmed, msg := businessToolRequest(t, router, g, "operation_batch_confirm", "confirm", input)
	require.Equal(t, 200, status, msg)
	status, replayed, msg := businessToolRequest(t, router, g, "operation_batch_confirm", "confirm", input)
	require.Equal(t, 200, status, msg)
	require.Equal(t, confirmed.ReceiptID, replayed.ReceiptID)
	require.JSONEq(t, string(confirmed.Result), string(replayed.Result))
	// A different call cannot turn a committed batch into a refusal.
	status, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "changed-after-success", input)
	require.Equal(t, http.StatusConflict, status, msg)
	require.NoError(t, db.Raw("SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND name='operation_batch_confirm' AND status='failed'", g.RootRunID).Scan(&holds).Error)
	require.Zero(t, holds)
	for _, table := range []string{"ai.hold", "ai.job", "ai.agent_intent"} {
		require.NoError(t, db.Raw("SELECT count(*) FROM "+table+" WHERE request_id IN (SELECT id FROM ai.request WHERE run_id=?)", g.RootRunID).Scan(&holds).Error)
		require.EqualValues(t, 2, holds, table)
	}
	snapshot, err := b.Store.CostSnapshot(t.Context(), g.RootRunID)
	require.NoError(t, err)
	require.Equal(t, candidate.Total, snapshot.PendingCommitment)

	// A same-project run in another conversation cannot name this approval.
	eligible := db.Raw("SELECT ?::uuid", g.RootRunID)
	rows, err := pgagent.ReadConfirmedGenerations(t.Context(), db, otherGrant.RootRunID, &g.RootRunID, eligible)
	require.NoError(t, err)
	require.Empty(t, rows)
	next := domain.Admission{RootRunID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte("follow-up")), Scope: g.Scope, BudgetMicros: g.AvailableMicros}
	require.NoError(t, db.Raw("SELECT session_id FROM agent_business.run_authorization WHERE root_run_id=?", g.RootRunID).Row().Scan(&next.SessionID))
	require.NoError(t, b.Store.AdmitRun(t.Context(), next))
	rows, err = pgagent.ReadConfirmedGenerations(t.Context(), db, next.RootRunID, nil, eligible)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, g.RootRunID, rows[0].RunID)
	require.JSONEq(t, string(proposal.Candidate), string(rows[0].Candidate))
	require.JSONEq(t, string(confirmed.Result), string(rows[0].Confirmation))
	grant, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: next.RootRunID, SubmissionID: next.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	// Two text operations do not qualify as the first and second image.
	status, pick, msg := businessToolRequest(t, router, grant, "operation_result_reference", "image-position", map[string]any{"position": 2})
	require.Equal(t, http.StatusOK, status, msg)
	require.JSONEq(t, `{"state":"unavailable"}`, string(pick.Result))
}

func TestAgentSingleApprovalStillConfirmsOriginalQuote(t *testing.T) {
	db, b, router, actor, g := realCanvasBoundary(t)
	ledger := newCostGateway(t, db, g.Scope, g.RootRunID)
	b.WithGateway(&aigateway.Runtime{DB: db, Provider: unsentBatchProvider{t}})
	status, quoted, msg := businessToolRequest(t, router, g, "operation_quote", "single-quote", map[string]any{"model_key": ledger.model.Name, "mode": "text_to_text", "prompt": "辨认铜铃", "params": map[string]int{"max_tokens": 2}})
	require.Equal(t, http.StatusOK, status, msg)
	var target struct {
		OperationID uuid.UUID `json:"operation_id"`
	}
	require.NoError(t, json.Unmarshal(quoted.Result, &target))
	otherGrant := secondBatchRun(t, b, g)
	status, _, msg = businessToolRequest(t, router, otherGrant, "operation_propose", "other-run-propose", target)
	require.Equal(t, http.StatusNotFound, status, msg)
	public := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}}
	fromCanvas, err := public.Quote(t.Context(), actor, g.Scope.ProjectID, uuid.NewString(), operationhttp.QuoteItemRequest{ModelKey: ledger.model.Name, Mode: "text_to_text", Prompt: "画布报价", Params: json.RawMessage(`{"max_tokens":2}`)})
	require.NoError(t, err)
	status, _, msg = businessToolRequest(t, router, g, "operation_propose", "canvas-origin-propose", map[string]any{"operation_id": fromCanvas.OperationID})
	require.Equal(t, http.StatusNotFound, status, msg)
	status, proposed, msg := businessToolRequest(t, router, g, "operation_propose", "single-propose", target)
	require.Equal(t, http.StatusOK, status, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
	require.Equal(t, 2*creditMicros, proposal.BudgetMicros)
	approved, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.NoError(t, err)
	g, err = b.Store.Quiesce(t.Context(), g.RootRunID, domain.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: approved.DecisionID, AuthorizationRevision: approved.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: domain.ContinuationID(g.RootRunID, approved.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	status, confirmed, msg := businessToolRequest(t, router, g, "operation_confirm", "single-confirm", target)
	require.Equal(t, http.StatusOK, status, msg)
	status, replayed, msg := businessToolRequest(t, router, g, "operation_confirm", "single-confirm", target)
	require.Equal(t, http.StatusOK, status, msg)
	require.Equal(t, confirmed.ReceiptID, replayed.ReceiptID)
	require.JSONEq(t, string(confirmed.Result), string(replayed.Result))
	status, _, msg = businessToolRequest(t, router, g, "operation_confirm", "duplicate-confirm", target)
	require.Equal(t, http.StatusConflict, status, msg)
	var boundOperation uuid.UUID
	require.NoError(t, db.Raw("SELECT request_id FROM ai.agent_intent WHERE receipt_id = ? AND root_run_id = ?", confirmed.ReceiptID, g.RootRunID).Row().Scan(&boundOperation))
	require.Equal(t, target.OperationID, boundOperation)
	snapshot, err := b.Store.CostSnapshot(t.Context(), g.RootRunID)
	require.NoError(t, err)
	require.Equal(t, 2*creditMicros, snapshot.PendingCommitment)
}

type approvalCanvas struct {
	canvas.DocumentBinding
	err error
}

func (c *approvalCanvas) ReadDocumentBinding(context.Context, uuid.UUID) (canvas.Location, error) {
	return c.Location, c.err
}

func (c *approvalCanvas) ReadDocumentMetadata(context.Context, uuid.UUID) (canvas.DocumentBinding, error) {
	return c.DocumentBinding, c.err
}

func TestAgentBatchProposalIdentifiesVideoVariantsAndRejectsChangedCanvas(t *testing.T) {
	t.Run("local", func(t *testing.T) { checkBatchRevision(t, false) })
	t.Run("independent", func(t *testing.T) { checkBatchRevision(t, true) })
}

func checkBatchRevision(t *testing.T, independent bool) {
	db, b, router, actor, g := realCanvasBoundary(t)
	ledger := newCostGateway(t, db, g.Scope, g.RootRunID)
	b.WithGateway(&aigateway.Runtime{DB: db, Provider: unsentBatchProvider{t}})
	model := ledger.model
	model.ID, model.Name, model.Protocol = uuid.New(), "video-"+uuid.NewString(), "media"
	model.Capability, model.Modes = "video.generate", []string{"text2video"}
	model.Price.Output, model.Price.Request = 0, creditMicros
	model.Parameters = map[string]gateway.Parameter{"resolution": {Type: "string"}, "duration": {Type: "integer"}, "ratio": {Type: "string"}, "private_setting": {Type: "string"}}
	require.NoError(t, ledger.store.PublishModel(t.Context(), model))
	status, created, msg := businessToolRequest(t, router, g, "canvas_create", "canvas", map[string]any{"name": "视频候选"})
	require.Equal(t, http.StatusOK, status, msg)
	var doc canvasdomain.Document
	require.NoError(t, json.Unmarshal(created.Result, &doc))
	prompt := "雨夜的街口"
	node := canvasdomain.Node{ID: uuid.New(), NodeType: "text", NodeAction: "resource", Title: "街口", Config: canvasdomain.NodeConfig{Text: &prompt}}
	status, _, msg = businessToolRequest(t, router, g, "canvas_commands", "node", agentwire.CanvasCommandsInput{CanvasID: doc.ID, ExpectedRevision: doc.Revision, Operations: []canvasdomain.Operation{{Type: "create_node", Node: &node}}})
	require.Equal(t, http.StatusOK, status, msg)
	var revision int64
	require.NoError(t, db.Raw("SELECT revision FROM canvas.document WHERE id=?", doc.ID).Row().Scan(&revision))
	require.Greater(t, revision, doc.Revision, msg)
	items := []map[string]any{}
	for i, resolution := range []string{"720p", "1080p"} {
		items = append(items, map[string]any{"model_key": model.Name, "mode": "text2video", "prompt": prompt, "params": map[string]any{"duration": 5 + i*3, "resolution": resolution, "ratio": "16:9", "private_setting": "supplier-only-marker"}, "source": map[string]any{"canvas_id": doc.ID, "node_id": node.ID, "revision": revision}})
	}
	status, quote, msg := businessToolRequest(t, router, g, "operation_batch_quote", "video-quote", map[string]any{"items": items})
	require.Equal(t, http.StatusOK, status, msg)
	var target struct {
		BatchID uuid.UUID `json:"batch_id"`
	}
	require.NoError(t, json.Unmarshal(quote.Result, &target))
	owner := &approvalCanvas{DocumentBinding: canvas.DocumentBinding{Location: canvas.Location{CanvasID: doc.ID, ProjectID: g.Scope.ProjectID, ScopeID: g.Scope.ScopeID}, Revision: revision}}
	if independent {
		b.WithCanvasBindings(owner)
	}
	status, proposed, msg := businessToolRequest(t, router, g, "operation_batch_propose", "video-propose", target)
	require.Equal(t, http.StatusOK, status, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
	var candidate struct {
		Items []struct {
			NodeID uuid.UUID       `json:"node_id"`
			Params json.RawMessage `json:"params"`
			Prompt string          `json:"final_prompt"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &candidate))
	require.Len(t, candidate.Items, 2)
	require.Equal(t, node.ID, candidate.Items[0].NodeID)
	require.Equal(t, prompt, candidate.Items[0].Prompt)
	require.Equal(t, prompt, candidate.Items[1].Prompt)
	require.JSONEq(t, `{"duration_seconds":5,"resolution":"720p","aspect_ratio":"16:9"}`, string(candidate.Items[0].Params))
	require.JSONEq(t, `{"duration_seconds":8,"resolution":"1080p","aspect_ratio":"16:9"}`, string(candidate.Items[1].Params))
	require.NotContains(t, string(proposal.Candidate), "supplier-only")
	approve := func() error {
		_, err := b.Store.Decide(t.Context(), actor, g.Scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
		return err
	}
	if independent {
		original := owner.Location
		owner.ProjectID = uuid.New()
		require.ErrorIs(t, approve(), domain.ErrNotFound)
		owner.Location = original
		owner.ScopeID = uuid.New()
		require.ErrorIs(t, approve(), domain.ErrNotFound)
		owner.Location = original
		owner.CanvasID = uuid.New()
		require.ErrorIs(t, approve(), domain.ErrNotFound)
		owner.Location = original
		owner.err = context.DeadlineExceeded
		require.ErrorIs(t, approve(), context.DeadlineExceeded)
		owner.err = nil
		owner.Revision++
	} else {
		otherGrant := secondBatchRun(t, b, g)
		anotherNode := node
		anotherNode.ID = uuid.New()
		status, _, msg = businessToolRequest(t, router, otherGrant, "canvas_commands", "edit-while-reviewing", agentwire.CanvasCommandsInput{CanvasID: doc.ID, ExpectedRevision: revision, Operations: []canvasdomain.Operation{{Type: "create_node", Node: &anotherNode}}})
		require.Equal(t, http.StatusOK, status, msg)
	}
	require.ErrorIs(t, approve(), domain.ErrConflict)
}
