package aigateway_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestAgentDispatchTextTariff(t *testing.T) {
	ctx := t.Context()
	db, store, _, actor := fixture(t, 10)
	normal := domain.TextRates{Input: "2", CacheRead: "1", CacheWrite: "2", Output: "4"}
	discount := domain.TextRates{Input: "1", CacheRead: "0.5", CacheWrite: "1", Output: "2"}
	price := domain.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1", TextTariff: &domain.TextTariff{
		Tiers: []domain.TextTier{{TextRates: normal}}, Schedule: "ark_weekday_cn", OffPeak: &discount,
	}}
	model := domain.Model{
		ID: uuid.New(), Name: "agent-window-" + uuid.NewString(), Protocol: "chat", Price: price,
		MaxInput: 8192, MaxOutput: 1000, PurchaseCap: 100000, Tools: true, Stream: true,
	}
	require.NoError(t, store.PublishModel(ctx, model))
	route := domain.Route{
		ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(),
		Protocol: "chat", BaseURL: "https://8.8.8.8/v1", UpstreamModel: "text", Purchase: price,
	}
	require.NoError(t, store.PublishRoute(ctx, route, []byte("synthetic"), "fixture", 2, 10000))

	in := pg.AgentDispatchPlanInput{
		Actor: actor.ID, Scope: actor.ScopeID, DispatchID: uuid.New(), IdempotencyKey: uuid.NewString(),
		InputHash: domain.Digest([]byte("storyboard")), ModelKey: model.Name, ModelRelease: model.ID, MaxOutputTokens: 900,
	}
	plan, err := store.ResolveAgentDispatchPlan(ctx, in)
	require.NoError(t, err)
	receipt := pg.AgentDispatchSettleInput{
		Scope: in.Scope, FreezeID: plan.FreezeID, AttemptID: uuid.New(), ChannelID: route.ID,
		UsageSource: "provider_usage", ProviderRequestID: uuid.NewString(), Status: "succeeded", FinishReason: "tool-calls",
		Usage: domain.Usage{Input: 2682, Output: 574, Reasoning: 192},
	}
	for range 2 {
		result, err := store.SettleAgentDispatch(ctx, receipt)
		require.NoError(t, err)
		require.Equal(t, "settled", result.SettlementStatus)
	}
	record, err := store.Read(ctx, in.Scope, plan.FreezeID)
	require.NoError(t, err)
	require.NotNil(t, record.Receipt)
	usage := record.Receipt.Usage
	require.False(t, usage.BillingStartedAt.IsZero())
	var started, received time.Time
	require.NoError(t, db.Raw("SELECT started_at,received_at FROM ai.attempt WHERE request_id=? AND number=1", plan.FreezeID).Row().Scan(&started, &received))
	require.True(t, usage.BillingStartedAt.Equal(started))
	require.WithinRange(t, usage.BillingReceivedAt, started, received)
	cost, err := price.Cost(usage)
	require.NoError(t, err)
	require.Positive(t, cost)
	require.Equal(t, cost, record.Receipt.PurchaseMicros)
	require.EqualValues(t, 1, record.Charged)
	require.Equal(t, record.Held, record.Charged+record.Released)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'", plan.FreezeID).Row().Scan(&count))
	require.Equal(t, 1, count)

	// No rate can be inferred when the supplier interval spans the 09:00 switch.
	var dispatch application.Dispatch
	dispatch.Route = route
	dispatch.Call.Model = model
	start := time.Date(2026, time.December, 21, 0, 59, 59, 0, time.UTC)
	_, err = application.MeterTextReceipt(dispatch, application.TextEvidence{
		Usage: receipt.Usage, Started: start, Received: start.Add(2 * time.Second),
	})
	require.ErrorIs(t, err, domain.ErrUnknown)
}
