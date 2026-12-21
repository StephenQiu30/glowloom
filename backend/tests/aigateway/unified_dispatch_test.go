package aigateway_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestPiDispatchBindsAttemptAndPricesBeforeSend(t *testing.T) {
	db, store, m, a := fixture(t)
	ctx := t.Context()
	in := pg.AgentDispatchPlanInput{Actor: a.ID, Scope: a.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("request")), ModelKey: m.Name, ModelRelease: m.ID, MaxOutputTokens: 100}
	plan, err := store.ResolveAgentDispatchPlan(ctx, in)
	require.NoError(t, err)
	require.Equal(t, in.DispatchID, plan.FreezeID)
	require.Len(t, plan.Candidates, 1)
	route := plan.Candidates[0].Route
	var attempt uuid.UUID
	require.NoError(t, db.Raw("SELECT id FROM ai.attempt WHERE request_id=? AND route_id=? AND state='sending'", in.DispatchID, route.ID).Row().Scan(&attempt))
	_, err = store.ResolveAgentDispatchPlan(ctx, in)
	require.ErrorIs(t, err, domain.ErrConflict, "a second plan must never grant another send")
	revised := route.Purchase
	revised.Output *= 2
	_, err = store.PublishRoutePurchase(ctx, route.ID, pg.SaleChange{Version: route.PurchaseVersion, Price: revised})
	require.NoError(t, err)
	usage := domain.Usage{Input: 42, CacheRead: 9, Output: 17}
	receipt := pg.AgentDispatchSettleInput{Scope: in.Scope, FreezeID: plan.FreezeID, AttemptID: uuid.New(), ChannelID: route.ID, ProviderRequestID: "provider-" + uuid.NewString(), Status: "succeeded", UsageSource: "provider_usage", Usage: usage}
	wrong := receipt
	wrong.ChannelID = uuid.New()
	_, err = store.SettleAgentDispatch(ctx, wrong)
	require.ErrorIs(t, err, domain.ErrConflict)
	for range 2 {
		paid, err := store.SettleAgentDispatch(ctx, receipt)
		require.NoError(t, err)
		require.Equal(t, "settled", paid.SettlementStatus)
	}
	row, err := store.Read(ctx, in.Scope, in.DispatchID)
	require.NoError(t, err)
	require.NotNil(t, row.Receipt)
	want, err := route.Purchase.Cost(usage)
	require.NoError(t, err)
	require.Equal(t, want, row.Receipt.PurchaseMicros)
	require.Equal(t, receipt.AttemptID.String(), row.Receipt.AgentAttemptID)
	require.Equal(t, row.Held, row.Charged+row.Released)
	receipt.Usage.Output++
	_, err = store.SettleAgentDispatch(ctx, receipt)
	require.ErrorIs(t, err, domain.ErrConflict, "conflicting receipt is not a replay")
	var events int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind IN ('freeze','settle')", in.DispatchID).Row().Scan(&events))
	require.Equal(t, 2, events)
}
func TestPiDispatchUnknownRequiresSupplierEvidence(t *testing.T) {
	for i, u := range []domain.Usage{{}, {Input: 200, Output: 11}, {Input: 9000, Output: 1}} {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			db, store, m, a := fixture(t)
			ctx := t.Context()
			in := pg.AgentDispatchPlanInput{Actor: a.ID, Scope: a.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("pi")), ModelKey: m.Name, MaxOutputTokens: 10}
			plan, err := store.ResolveAgentDispatchPlan(ctx, in)
			require.NoError(t, err)
			report := pg.AgentDispatchSettleInput{Scope: a.ScopeID, FreezeID: plan.FreezeID, ChannelID: plan.Candidates[0].Route.ID, AttemptID: uuid.New(), Status: "succeeded", UsageSource: "provider_usage", Usage: u, ProviderRequestID: "upstream-id"}
			out, err := store.SettleAgentDispatch(ctx, report)
			require.NoError(t, err)
			require.Equal(t, "reconciliation_required", out.SettlementStatus)
			var id uuid.UUID
			require.NoError(t, db.Raw("SELECT id FROM ai.attempt WHERE request_id=? AND state='unknown'", plan.FreezeID).Row().Scan(&id))
			row, err := store.Read(ctx, in.Scope, in.DispatchID)
			require.NoError(t, err)
			require.Equal(t, "unknown", row.State)
			require.Zero(t, row.Charged+row.Released)
			fixed, err := store.Reconcile(ctx, pg.Reconciliation{Request: plan.FreezeID, Attempt: id, NotCharged: true, Reference: "invoice", Reason: "original provider invoice confirms zero cost"})
			require.NoError(t, err)
			require.Equal(t, "released", fixed.State)
			require.Equal(t, row.Held, fixed.Released)
		})
	}
}

func TestPiDispatchRequiresProofOfNoSend(t *testing.T) {
	_, store, m, a := fixture(t)
	ctx := t.Context()
	in := pg.AgentDispatchPlanInput{Actor: a.ID, Scope: a.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(), InputHash: domain.Digest([]byte("unrouted")), ModelKey: m.Name, MaxOutputTokens: 10}
	plan, err := store.ResolveAgentDispatchPlan(ctx, in)
	require.NoError(t, err)
	report := pg.AgentDispatchSettleInput{Scope: a.ScopeID, FreezeID: plan.FreezeID, Status: "failed_pre_send", UsageSource: "missing"}
	for _, code := range []string{"provider_auth_failed", "request_cancelled", "provider_outcome_unknown"} {
		report.ErrorCode = code
		result, err := store.SettleAgentDispatch(ctx, report)
		require.NoError(t, err)
		require.Equal(t, "reconciliation_required", result.SettlementStatus)
	}
	report.ErrorCode = "no_healthy_channel"
	report.RawUsageJSON = []byte(`{"completion_tokens": 1}`)
	result, err := store.SettleAgentDispatch(ctx, report)
	require.NoError(t, err)
	require.Equal(t, "reconciliation_required", result.SettlementStatus)
	held, err := store.Read(ctx, in.Scope, in.DispatchID)
	require.NoError(t, err)
	require.Equal(t, "unknown", held.State)
	require.Zero(t, held.Released+held.Charged)
	report.RawUsageJSON = []byte("{}")
	for range 2 {
		result, err = store.SettleAgentDispatch(ctx, report)
		require.NoError(t, err)
		require.Equal(t, "released", result.SettlementStatus)
	}
}

func TestPiDispatchRequiresReviewedToolCapability(t *testing.T) {
	ctx := t.Context()
	f := newRelease(t)
	in := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(),
		InputHash: domain.Digest([]byte("tool")), ModelKey: f.name, ModelRelease: f.release, Tools: true, InputBytes: 100}
	_, err := f.store.ResolveAgentDispatchPlan(ctx, in)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	wallet, err := f.store.Wallet(ctx, f.actor.ScopeID)
	require.NoError(t, err)
	require.Zero(t, wallet["held"])
	var count int
	require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.request WHERE id=?", in.DispatchID).Row().Scan(&count))
	require.Zero(t, count)
}

func TestPiDispatchKeepsHoldOnMissingDispatchIdentity(t *testing.T) {
	ctx := t.Context()
	f := newRelease(t)
	in := pg.AgentDispatchPlanInput{Actor: f.actor.ID, Scope: f.actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(),
		InputHash: domain.Digest([]byte("identity")), ModelKey: f.name, ModelRelease: f.release, InputBytes: 100}
	plan, err := f.store.ResolveAgentDispatchPlan(ctx, in)
	require.NoError(t, err)
	_, err = f.store.SettleAgentDispatch(ctx, pg.AgentDispatchSettleInput{Scope: in.Scope, FreezeID: plan.FreezeID, Status: "failed_pre_send"})
	require.ErrorIs(t, err, domain.ErrForbidden)
	rec, err := f.store.Read(ctx, in.Scope, plan.FreezeID)
	require.NoError(t, err)
	require.Positive(t, rec.Held)
	require.Zero(t, rec.Released)
	require.Zero(t, rec.Charged)
}
