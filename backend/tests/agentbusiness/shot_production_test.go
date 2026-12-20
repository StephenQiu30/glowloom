package agentbusiness_test

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestOnlyTwoSelectedDraftShotsCanReachTheLedger(t *testing.T) {
	db, b, router, actor, initial := realCanvasBoundary(t)
	status, receipt, msg := businessToolRequest(t, router, initial, "canvas_create", "video-storyboard", map[string]any{"name": "八镜选两镜"})
	require.Equal(t, 200, status, msg)
	var doc graph.Document
	require.NoError(t, json.Unmarshal(receipt.Result, &doc))
	scope := initial.Scope
	scope.CanvasID = &doc.ID
	grant := func(selection any) domain.Grant {
		var model json.RawMessage
		if selection != nil {
			model, _ = json.Marshal(map[string]any{"shot_production": selection})
		}
		start := domain.Admission{Scope: scope, RootRunID: uuid.New(), SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), BudgetMicros: 100 * creditMicros, ContentHash: domain.ContentHash(selection), ModelSelection: model}
		require.NoError(t, b.Store.AdmitRun(t.Context(), start))
		g, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: start.RootRunID, SubmissionID: start.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
		require.NoError(t, err)
		return g
	}
	result, cards := agentfixture.WriteShots(t, b, scope)
	pin := map[string]any{"canvas_id": doc.ID, "node_ids": []uuid.UUID{result.Nodes[1].ID, result.Nodes[4].ID}, "revision": fmt.Sprint(result.Revision), "commit_seq": fmt.Sprint(result.Commit)}
	g := grant(pin)
	ledger := newCostGateway(t, db, scope, g.RootRunID)
	b.WithGateway(&aigateway.Runtime{DB: db, Objects: loopbackReceiptStorage(t, db), Provider: unsentBatchProvider{t}})
	publishShotModel(t, ledger)
	model := ledger.model
	item := func(i int) map[string]any {
		return map[string]any{"source": map[string]any{"canvas_id": doc.ID, "node_id": result.Nodes[i].ID, "revision": result.Revision}, "model_key": model.Name, "capability": model.Capability, "mode": "text2video", "prompt": cards[i]["text"], "params": map[string]any{"duration": 5}, "output_count": 1}
	}
	for j, indices := range [][]int{{1, 2}, {4, 1}, {1, 1}, {0, 1, 2, 3, 4, 5, 6, 7}, {1}} {
		var items []map[string]any
		for _, i := range indices {
			items = append(items, item(i))
		}
		code, _, _ := businessToolRequest(t, router, g, "operation_batch_quote", fmt.Sprintf("unauthorized-%d", j), map[string]any{"items": items})
		require.NotEqual(t, 200, code, "out-of-scope selection %v", indices)
	}
	code, _, _ := businessToolRequest(t, router, g, "operation_quote", "single-bypass", item(1))
	require.NotEqual(t, 200, code)
	quoteCount := func() int64 {
		var total int64
		require.NoError(t, db.Raw(`SELECT count(*) FROM ai.quote WHERE contract->>'Run'=?`, g.RootRunID.String()).Scan(&total).Error)
		return total
	}
	for k, override := range []map[string]any{{"mode": "image2video"}, {"output_count": 2}, {"capability": "image.generate"}, {"source": nil}} {
		wrong := item(1)
		for key, value := range override {
			wrong[key] = value
		}
		code, _, _ = businessToolRequest(t, router, g, "operation_batch_quote", fmt.Sprintf("unsupported-%d", k), map[string]any{"items": []any{wrong, item(4)}})
		require.NotEqual(t, 200, code)
	}
	require.Zero(t, quoteCount())
	code, quoted, msg := businessToolRequest(t, router, g, "operation_batch_quote", "chosen", map[string]any{"items": []any{item(1), item(4)}})
	require.Equal(t, 200, code, msg)
	require.EqualValues(t, 2, quoteCount())
	var target struct {
		ID uuid.UUID `json:"batch_id"`
	}
	require.NoError(t, json.Unmarshal(quoted.Result, &target))
	code, proposed, msg := businessToolRequest(t, router, g, "operation_batch_propose", "proposal", target)
	require.Equal(t, 200, code, msg)
	var proposal domain.Proposal
	require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
	var frozen struct {
		Items []struct {
			Node      uuid.UUID `json:"node_id"`
			Shot      uuid.UUID `json:"draft_shot_id"`
			Title     string    `json:"draft_shot_title"`
			Operation uuid.UUID `json:"operation_id"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &frozen))
	require.Len(t, frozen.Items, 2)
	for index, ordinal := range []int{1, 4} {
		require.Equal(t, result.Nodes[ordinal].ID, frozen.Items[index].Node)
		require.Equal(t, result.Nodes[ordinal].ShotID, frozen.Items[index].Shot)
		require.Equal(t, "分镜 · "+cards[ordinal]["title"], frozen.Items[index].Title)
	}
	require.EqualValues(t, 2*creditMicros, proposal.BudgetMicros)
	code, _, _ = businessToolRequest(t, router, g, "operation_propose", "extract", map[string]any{"operation_id": frozen.Items[0].Operation})
	require.NotEqual(t, 200, code)
	decision, err := b.Store.Decide(t.Context(), actor, scope.ProjectID, g.RootRunID, domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.NoError(t, err)
	g, err = b.Store.Quiesce(t.Context(), g.RootRunID, domain.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: decision.DecisionID, AuthorizationRevision: decision.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: domain.ContinuationID(g.RootRunID, decision.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	for range 2 {
		code, _, msg = businessToolRequest(t, router, g, "operation_batch_confirm", "chosen-confirm", target)
		require.Equal(t, 200, code, msg)
	}
	var charges []struct {
		ID     uuid.UUID
		Node   uuid.UUID
		Amount int64
	}
	require.NoError(t, db.Raw(`SELECT r.id,(c.source->>'node_id')::uuid AS node,h.amount FROM ai.request r JOIN ai.hold h ON h.request_id=r.id JOIN ai.job j ON j.request_id=r.id JOIN ai.creation c ON c.id=r.id WHERE r.run_id=?`, g.RootRunID).Scan(&charges).Error)
	require.Len(t, charges, 2)
	for _, charge := range charges {
		require.EqualValues(t, 1, charge.Amount)
		require.Condition(t, func() bool {
			for _, candidate := range frozen.Items {
				if candidate.Node == charge.Node && candidate.Operation == charge.ID {
					return true
				}
			}
			return false
		})
	}
}
