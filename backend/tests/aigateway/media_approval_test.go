package aigateway_test

import (
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func startMediaApproval(t *testing.T, f *releaseFixture, runtime *aigateway.Runtime, project uuid.UUID, limit int64) (*agentwire.Boundary, agent.Grant) {
	t.Helper()
	ctx, run := t.Context(), uuid.New()
	boundary := agentwire.NewBoundary(f.db, runtime.AgentModel).WithGateway(runtime)
	admission := agent.Admission{RootRunID: run, SessionID: uuid.New(), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: agent.Hash([]byte("reviewed video")), Scope: agent.Scope{ActorID: f.actor.ID, OrgID: f.actor.OrgID, ScopeID: f.actor.ScopeID, ProjectID: project}, BudgetMicros: limit}
	require.NoError(t, boundary.Store.AdmitRun(ctx, admission))
	grant, err := boundary.Store.RegisterGrant(ctx, agent.GrantRequest{RootRunID: run, SubmissionID: admission.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	return boundary, grant
}

func approveMedia(t *testing.T, f *releaseFixture, boundary *agentwire.Boundary, grant agent.Grant, proposal agent.Proposal) agent.Grant {
	t.Helper()
	ctx, run, project := t.Context(), grant.RootRunID, grant.Scope.ProjectID
	decision, err := boundary.Store.Decide(ctx, f.actor, project, run, agent.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
	require.NoError(t, err)
	grant, err = boundary.Store.Quiesce(ctx, run, agent.QuiescedReceipt{ReceiptID: uuid.New(), DecisionID: decision.DecisionID, AuthorizationRevision: decision.AuthorizationRevision, OwnerEpoch: 1, ContinuationID: agent.ContinuationID(run, decision.DecisionID), LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	return grant
}

func videoForApproval(m domain.Model, prompt string) map[string]any {
	return map[string]any{"model_key": m.Name, "capability": m.Capability, "mode": "text2video", "prompt": prompt, "output_count": 1,
		"params": map[string]any{"duration": 5, "resolution": "720p", "ratio": "16:9"}}
}

func TestMediaReleaseSingleApprovalRequiresOriginalCap(t *testing.T) {
	for _, tc := range []string{"approved", "understated", "exchanged-detail"} {
		t.Run(tc, func(t *testing.T) {
			ctx := t.Context()
			f := mediaReviews(t, seedance20, "text2video")
			m := f.publishMedia(ctx, t)
			require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "initial", 50))
			project := entrypointProject(t, f.db, f.actor)
			runtime := &aigateway.Runtime{DB: f.db, Objects: fixtureMediaStorage(t, f.db), Provider: providerFunc(textProvider)}
			boundary, grant := startMediaApproval(t, f, runtime, project, 5100000)
			invoke := approvalCaller(t, boundary, &grant)
			quote, status := invoke("operation_quote", "quote", videoForApproval(m, "single"), 0)
			require.Equal(t, 200, status)
			var values map[string]any
			require.NoError(t, json.Unmarshal(quote.Result, &values))
			require.Equal(t, m.VersionID().String(), values["price_version"])
			target := map[string]any{"operation_id": values["operation_id"]}
			if tc != "approved" {
				delete(values, "source")
				values["canvas_revision"] = 0
				values["canvas_id"] = nil
				values["authorized_micros"] = 5100000
				if tc == "understated" {
					values["authorized_micros"] = 5000000
				} else {
					values["quote_detail"] = map[string]any{"authorized_credits": "50"}
				}
				raw, err := json.Marshal(values)
				require.NoError(t, err)
				proposal, err := boundary.Store.Propose(ctx, agent.ProposalInput{Grant: grant, RequestID: uuid.New(), CandidateHash: agent.Hash(raw), PriceVersion: m.VersionID().String(), BudgetMicros: 5100000, Candidate: raw})
				require.NoError(t, err)
				_, err = boundary.Store.Decide(ctx, f.actor, project, grant.RootRunID, agent.DecisionInput{RequestID: uuid.New(), Action: "approve", ProposalID: proposal.ProposalID, CandidateHash: proposal.CandidateHash, ExpectedAuthorizationRevision: proposal.AuthorizationRevision})
				require.ErrorIs(t, err, agent.ErrConflict)
				balance, err := f.store.Wallet(ctx, f.actor.ScopeID)
				require.NoError(t, err)
				require.Zero(t, balance["held"])
				return
			}
			proposed, status := invoke("operation_propose", "propose", target, 0)
			require.Equal(t, 200, status)
			var proposal agent.Proposal
			require.NoError(t, json.Unmarshal(proposed.Result, &proposal))
			require.EqualValues(t, 5100000, proposal.BudgetMicros)
			var candidate struct {
				Cap    int64 `json:"authorized_micros"`
				Amount int64 `json:"quote_micros"`
			}
			require.NoError(t, json.Unmarshal(proposal.Candidate, &candidate))
			require.EqualValues(t, 5000000, candidate.Amount)
			require.Equal(t, proposal.BudgetMicros, candidate.Cap)
			grant = approveMedia(t, f, boundary, grant, proposal)
			_, status = invoke("operation_confirm", "low-cap", target, candidate.Amount)
			require.Equal(t, 409, status)
			confirmed, status := invoke("operation_confirm", "confirm", target, candidate.Cap)
			require.Equal(t, 200, status)
			require.Equal(t, agent.CallStatusCompleted, confirmed.Status)
			pending, err := boundary.Store.CostSnapshot(ctx, grant.RootRunID)
			require.NoError(t, err)
			require.Equal(t, candidate.Amount, pending.PendingCommitment)
			require.EqualValues(t, 100000, pending.Remaining)
		})
	}
}

// Exercise the production approval endpoint and the worker on one run. Each
// child can consume its own supplement only after that amount is available.
func approveAndSettleVideoBatch(t *testing.T, f *releaseFixture, m domain.Model, project uuid.UUID, runtime *aigateway.Runtime) {
	t.Helper()
	const limit = 10200000
	boundary, grant := startMediaApproval(t, f, runtime, project, limit)
	ctx, run := t.Context(), grant.RootRunID
	invoke := approvalCaller(t, boundary, &grant)
	items := []map[string]any{videoForApproval(m, "first"), videoForApproval(m, "second")}
	quote, status := invoke("operation_batch_quote", "quote", map[string]any{"items": items}, 0)
	require.Equal(t, 200, status)
	var batch operation.CreateBatchFreeQuoteResult
	require.NoError(t, json.Unmarshal(quote.Result, &batch))
	require.True(t, batch.Confirmable)
	require.EqualValues(t, 10000000, batch.TotalMicros)
	rows, err := aigateway.ReadCreationBatchQuotes(ctx, f.db, f.actor, project, run, *batch.BatchID, "agent_creation")
	require.NoError(t, err)
	require.Len(t, rows, 2)
	for i, row := range rows {
		pending, err := aigateway.LockPendingCreationQuote(ctx, f.db, f.actor, project, run, row.OperationID, "agent_creation")
		require.NoError(t, err)
		require.Equal(t, *batch.Items[i].OperationID, row.OperationID)
		require.Equal(t, m.VersionID(), pending.ModelVersion)
		require.Equal(t, pending.ModelVersion, row.PriceVersion)
		require.EqualValues(t, 5000000, row.QuoteMicros)
		require.Equal(t, row.QuoteMicros, pending.Quote.QuoteMicros)
		require.EqualValues(t, 5100000, pending.AuthorizedMicros)
		require.Equal(t, pending.AuthorizedMicros, row.AuthorizedMicros)
	}
	target := map[string]any{"batch_id": batch.BatchID}
	receipt, status := invoke("operation_batch_propose", "propose", target, 0)
	require.Equal(t, 200, status)
	var proposal agent.Proposal
	require.NoError(t, json.Unmarshal(receipt.Result, &proposal))
	require.EqualValues(t, 10200000, proposal.BudgetMicros)
	var frozen struct {
		Unit  string `json:"quote_unit"`
		Total int64  `json:"total_micros"`
		Cap   int64  `json:"authorized_micros"`
		Items []struct {
			ID       uuid.UUID `json:"operation_id"`
			Price    uuid.UUID `json:"price_version"`
			Reserved int64     `json:"quote_micros"`
			Cap      int64     `json:"authorized_micros"`
		} `json:"items"`
	}
	require.NoError(t, json.Unmarshal(proposal.Candidate, &frozen))
	require.Equal(t, "credits", frozen.Unit)
	require.Equal(t, batch.TotalMicros, frozen.Total)
	require.Equal(t, proposal.BudgetMicros, frozen.Cap)
	require.Len(t, frozen.Items, 2)
	for i, item := range frozen.Items {
		require.Equal(t, rows[i].OperationID, item.ID)
		require.Equal(t, rows[i].PriceVersion, item.Price)
		require.Equal(t, rows[i].QuoteMicros, item.Reserved)
		require.Equal(t, rows[i].AuthorizedMicros, item.Cap)
	}
	grant = approveMedia(t, f, boundary, grant, proposal)
	_, status = invoke("operation_batch_confirm", "understated", target, batch.TotalMicros)
	require.NotEqual(t, 200, status)
	balance, err := f.store.Wallet(ctx, f.actor.ScopeID)
	require.NoError(t, err)
	require.Zero(t, balance["held"])

	confirmed, status := invoke("operation_batch_confirm", "confirm", target, frozen.Cap)
	require.Equal(t, 200, status)
	require.Equal(t, agent.CallStatusCompleted, confirmed.Status, string(confirmed.Result))
	again, status := invoke("operation_batch_confirm", "confirm", target, frozen.Cap)
	require.Equal(t, 200, status)
	require.Equal(t, confirmed.ReceiptID, again.ReceiptID)
	balance, err = f.store.Wallet(ctx, f.actor.ScopeID)
	require.NoError(t, err)
	require.EqualValues(t, 100, balance["held"])
	require.Zero(t, balance["available"])
	pending, err := boundary.Store.CostSnapshot(ctx, run)
	require.NoError(t, err)
	require.Equal(t, batch.TotalMicros, pending.PendingCommitment)
	require.Zero(t, pending.SettledCharge)
	for _, item := range frozen.Items {
		var ceiling, held, authorized int64
		require.NoError(t, f.db.Raw(`SELECT c.max_micros,v.held_micros,v.authorized_credits FROM ai.call_cost v
        JOIN agent_business.call_receipt c ON c.receipt_id=v.receipt_id WHERE v.request_id=?`, item.ID).Row().Scan(&ceiling, &held, &authorized))
		require.Equal(t, item.Cap, ceiling)
		require.Equal(t, item.Reserved, held)
		require.EqualValues(t, 51, authorized)
	}

	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	execute := func(n int, kinds ...string) {
		t.Helper()
		for _, kind := range kinds {
			_, err := handlers[kind](ctx, taskruntime.Job{Kind: kind, BusinessID: frozen.Items[n].ID.String()})
			require.NoError(t, err, kind)
		}
	}
	check := func(available, held, charged int64) {
		t.Helper()
		balance, err := f.store.Wallet(ctx, f.actor.ScopeID)
		require.NoError(t, err)
		require.Equal(t, available, balance["available"])
		require.Equal(t, held, balance["held"])
		snapshot, err := boundary.Store.CostSnapshot(ctx, run)
		require.NoError(t, err)
		require.Equal(t, held*100000, snapshot.PendingCommitment)
		require.Equal(t, charged*100000, snapshot.SettledCharge)
		require.Equal(t, limit-(charged+held)*100000, snapshot.Remaining)
	}
	execute(0, "ai.execute", "ai.poll", "ai.deliver", "ai.settle")
	check(0, 100, 0)
	execute(1, "ai.execute", "ai.poll", "ai.deliver", "ai.settle")
	check(4, 50, 46)
	f.replayVideoSettlement(t, frozen.Items[0].ID, func() { check(4, 50, 46) })
	for range 2 {
		execute(0, "ai.settle")
		execute(1, "ai.settle")
		check(3, 0, 97)
	}
	for i, item := range frozen.Items {
		actual, err := f.store.Read(ctx, f.actor.ScopeID, item.ID)
		require.NoError(t, err)
		require.Equal(t, "settled", actual.State)
		require.Equal(t, []int64{51, 46}[i], actual.Charged)
		require.Equal(t, []int64{1, 0}[i], actual.ExtraCharged)
		require.Equal(t, []int64{0, 4}[i], actual.Released)
	}
}

// Abort after the charge and delivery writes, before commit. Independent
// workers must see the original hold and can consume its supplement only once.
func (f *releaseFixture) replayVideoSettlement(t *testing.T, id uuid.UUID, checkRollback func()) {
	t.Helper()
	ctx := t.Context()
	abort := errors.New("simulated commit failure")
	err := f.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result, err := pg.New(tx, f.actor, f.auth).Settle(ctx, id)
		if err != nil {
			return err
		}
		require.Equal(t, "settled", result.State)
		require.EqualValues(t, 1, result.ExtraCharged)
		return abort
	})
	require.ErrorIs(t, err, abort)
	checkRollback()
	count := func(ledger, ready int) {
		t.Helper()
		var events, assets int
		require.NoError(t, f.db.Raw(`SELECT
         (SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'),
         (SELECT count(*) FROM media.media_asset WHERE source_ai_request_id=? AND status='ready')`, id, id).Row().Scan(&events, &assets))
		require.Equal(t, ledger, events)
		require.Equal(t, ready, assets)
	}
	count(0, 0)
	var workers sync.WaitGroup
	var failures [4]error
	for i := range failures {
		workers.Go(func() { _, failures[i] = f.store.Settle(ctx, id) })
	}
	workers.Wait()
	for _, failure := range failures {
		require.NoError(t, failure)
	}
	count(1, 1)
}
