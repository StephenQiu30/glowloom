package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
)

func TestVideoTokenEstimateUsesRequestCostWithoutReservingCredits(t *testing.T) {
	db, store, _, actor := fixture(t, 300)
	model := videoBillingModel(t, store)
	project := entrypointProject(t, db, actor)
	version, mode := model.ID.String(), "text2video"
	creation := aigateway.Creation{
		Runtime: &aigateway.Runtime{DB: db}, Authorize: fixtureAuthority,
	}
	draft := prompt.Draft{
		SchemaVersion: 1, ModelVersion: &version, Mode: &mode,
		Params:     map[string]any{"duration": float64(4)},
		Document:   prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph"}}},
		References: []prompt.Reference{},
		LabelState: prompt.LabelState{
			HighWater:   map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0},
			Allocations: map[string]prompt.LabelAllocation{},
		},
	}
	estimate, err := creation.Estimate(t.Context(), actor, project, draft)
	require.NoError(t, err)
	require.Equal(t, "87", estimate.Credits)
	require.Empty(t, estimate.MaximumCredits)
	require.Equal(t, "86400", estimate.Quantity)
	balance, err := store.Wallet(t.Context(), actor.ScopeID)
	require.NoError(t, err)
	require.EqualValues(t, 300, balance["available"])
	require.EqualValues(t, 0, balance["held"])
}

func videoBillingModel(t *testing.T, store *pg.Store) domain.Model {
	return gatewayfixture.VideoBillingModel(t, store)
}

type videoBillingDownload struct{ bytes []byte }

func (d videoBillingDownload) Download(ctx context.Context, _ string) (*mediaapp.Downloaded, error) {
	return mediaapp.ReadUpload(ctx, bytes.NewReader(d.bytes), "fixture.mp4")
}

func (videoBillingDownload) DownloadAuthenticated(context.Context, string, string) (*mediaapp.Downloaded, error) {
	return nil, domain.ErrInvalid
}

func TestVideoTokenBillingThroughCreationAndOriginalPoll(t *testing.T) {
	for _, tc := range []struct {
		name, usage, state        string
		tokens, charged, released int64
		available                 int64
	}{
		{"actual-usage", `{"completion_tokens":85000,"total_tokens":999999}`, "settled", 85000, 85, 2, 87},
		{"below-estimate", `{"completion_tokens":25000}`, "settled", 25000, 25, 62, 87},
		{"above-estimate", `{"completion_tokens":93600}`, "settled", 93600, 94, 0, 100},
		{"wait-for-funds", `{"completion_tokens":93600}`, "settled", 93600, 94, 0, 87},
		{"wait-for-member", `{"completion_tokens":93600}`, "settled", 93600, 94, 0, 100},
		{"missing-usage", `{"total_tokens":93600}`, "unknown", 0, 0, 0, 87},
		{"confirmed-failure", `{"completion_tokens":93600}`, "released", 93600, 0, 87, 87},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, store, _, actor := fixture(t, tc.available)
			var team sharedTeam
			authority := pg.Authority(fixtureAuthority)
			if tc.name == "wait-for-member" {
				team = sharedFixture(t, tc.available)
				db, actor, authority = team.db, team.member, aigateway.Authority
				store = pg.New(db, actor, authority)
			}
			m := videoBillingModel(t, store)
			project := entrypointProject(t, db, actor)
			output, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=1280x720:r=24", "-t", "4", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
			require.NoError(t, err)
			objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}}
			var submissions, polls int
			taskID := "video-billing-fixture"
			client := mediaClient(func(req *http.Request) (*http.Response, error) {
				if req.Method == http.MethodPost {
					submissions++
					if submissions > 1 {
						taskID = fmt.Sprintf("video-billing-fixture-%d", submissions)
					}
					return mediaResponse(200, fmt.Sprintf(`{"id":%q}`, taskID)), nil
				}
				polls++
				require.Equal(t, "/api/v3/contents/generations/tasks/"+taskID, req.URL.Path)
				if tc.state == "released" {
					return mediaResponse(200, fmt.Sprintf(`{"id":%q,"status":"failed","usage":%s}`, taskID, tc.usage)), nil
				}
				return mediaResponse(200, fmt.Sprintf(`{"id":%q,"status":"succeeded","content":{"video_url":"https://fixture.tos-cn-beijing.volces.com/out.mp4"},"usage":%s}`, taskID, tc.usage)), nil
			})
			runtime := &aigateway.Runtime{DB: db, Objects: fixtureMediaStorage(t, db), Provider: client,
				ResultDownloads: videoBillingDownload{output},
				MediaArchive:    mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{}),
			}
			creation := aigateway.Creation{Runtime: runtime, Authorize: authority}
			input := operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, Mode: "text2video", Prompt: "A silent test scene", Params: json.RawMessage(`{"duration":4}`), OutputCount: 1}
			quote, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
			require.NoError(t, err)
			require.EqualValues(t, 8700000, quote.QuoteMicros)
			require.True(t, quote.Confirmable, "only the requested duration is required in the wallet")
			require.Contains(t, string(quote.QuoteDetail), `"estimated_credits":87`)
			require.Contains(t, string(quote.QuoteDetail), `"estimated_tokens":86400`)
			require.Contains(t, string(quote.QuoteDetail), `"amount_kind":"actual_usage"`)
			require.NotContains(t, string(quote.QuoteDetail), `"max_charge_credits"`)
			input.Params = json.RawMessage(`{"duration":5}`)
			_, err = creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
			require.ErrorIs(t, err, domain.ErrInvalid)
			before, err := store.Wallet(t.Context(), actor.ScopeID)
			require.NoError(t, err)
			require.EqualValues(t, tc.available, before["available"])
			for range 2 {
				_, err = creation.Confirm(t.Context(), actor, project, quote.OperationID, "video-confirm")
				require.NoError(t, err)
			}
			record, err := store.Read(t.Context(), actor.ScopeID, quote.OperationID)
			require.NoError(t, err)
			require.EqualValues(t, 87, record.Held)
			if tc.name == "wait-for-member" {
				// Lowering the ceiling never releases an accepted hold.
				require.NoError(t, team.teams.ChangeCredit(t.Context(), team.admin, team.team, creditChange(actor, 0, "set", 86)))
			}
			_, err = creation.Execute(t.Context(), taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: quote.OperationID.String()})
			require.NoError(t, err)
			handlers := map[string]taskruntime.Handler{}
			runtime.RegisterWorker(handlers)
			run := func(kind string) {
				t.Helper()
				_, err := handlers[kind](t.Context(), taskruntime.Job{Kind: kind, BusinessID: quote.OperationID.String()})
				require.NoError(t, err)
			}
			run("ai.poll")
			record, err = store.Read(t.Context(), actor.ScopeID, quote.OperationID)
			require.NoError(t, err)
			require.Zero(t, record.Charged, "provider success is not delivery")
			if tc.state == "released" {
				require.Equal(t, tc.state, record.State)
				require.Equal(t, tc.released, record.Released)
				require.Equal(t, tc.tokens*50, record.Receipt.PurchaseMicros)
				require.Zero(t, objects.writes)
				require.Equal(t, 1, submissions)
				require.Equal(t, 1, polls)
				return
			}
			run("ai.deliver")
			run("ai.settle")
			if tc.name == "wait-for-member" {
				pending, err := store.Read(t.Context(), actor.ScopeID, quote.OperationID)
				require.NoError(t, err)
				require.Equal(t, "received", pending.State)
				require.NotNil(t, pending.Receipt)
				require.EqualValues(t, 87, pending.Held)
				require.Zero(t, pending.Charged)
				_, err = store.Settle(t.Context(), quote.OperationID)
				require.ErrorIs(t, err, domain.ErrMemberLimit)
				require.NoError(t, team.teams.ChangeCredit(t.Context(), team.owner, team.team, creditChange(actor, 1, "add", 8)))
				run("ai.settle")
				again, err := store.Settle(t.Context(), quote.OperationID)
				require.NoError(t, err)
				require.EqualValues(t, 94, again.Charged)
				page, err := runtime.Wallet(t.Context(), actor, nil, 20)
				require.NoError(t, err)
				require.Equal(t, "0", page.Member.Available)
				require.Equal(t, "94", page.Member.Spent)
				require.Equal(t, "0", page.Member.Held)
			}
			if tc.name == "wait-for-funds" {
				pending, err := store.Read(t.Context(), actor.ScopeID, quote.OperationID)
				require.NoError(t, err)
				require.Equal(t, "received", pending.State)
				require.Zero(t, pending.Charged)
				task, err := creation.Task(t.Context(), actor, project, quote.OperationID)
				require.NoError(t, err)
				require.Empty(t, task.Outputs)
				require.Equal(t, "credits_insufficient", task.BillingOutcome.Reason)
				var status string
				require.NoError(t, db.Raw("SELECT status FROM media.media_asset WHERE source_ai_request_id=?", quote.OperationID).Row().Scan(&status))
				require.Equal(t, "processing", status)
				require.NoError(t, store.Grant(t.Context(), actor.ScopeID, uuid.NewString(), 7))
				run("ai.settle")
			}
			run("ai.deliver")
			run("ai.poll")
			record, err = store.Read(t.Context(), actor.ScopeID, quote.OperationID)
			require.NoError(t, err)
			require.Equal(t, tc.state, record.State)
			require.Equal(t, tc.charged, record.Charged)
			require.Equal(t, tc.released, record.Released)
			require.Equal(t, tc.tokens, record.Receipt.Usage.Output)
			require.Equal(t, tc.tokens*50, record.Receipt.PurchaseMicros)
			task, err := creation.Task(t.Context(), actor, project, quote.OperationID)
			require.NoError(t, err)
			if tc.tokens == 0 {
				require.Empty(t, task.Outputs)
			} else {
				require.Equal(t, "ready", task.BillingOutcome.DeliveryState)
				require.Len(t, task.Outputs, 1)
			}
			var freezes, charges, releases int64
			require.NoError(t, db.Raw("SELECT count(*) FILTER (WHERE kind='freeze'),count(*) FILTER (WHERE kind='settle'),count(*) FILTER (WHERE kind='release') FROM ai.money_event WHERE request_id=?", quote.OperationID).Row().Scan(&freezes, &charges, &releases))
			expectedFreezes := 1
			if tc.charged > 87 {
				expectedFreezes++
			}
			require.EqualValues(t, expectedFreezes, freezes)
			if tc.released > 0 {
				require.EqualValues(t, 1, releases)
			} else {
				require.Zero(t, releases)
			}
			if tc.tokens == 0 {
				require.True(t, task.BillingOutcome.ReconciliationRequired)
				require.Zero(t, charges)
				config, err := store.Configuration(t.Context())
				require.NoError(t, err)
				unknown, err := json.Marshal(config["unknown"])
				require.NoError(t, err)
				require.Contains(t, string(unknown), quote.OperationID.String())
				var attempt uuid.UUID
				require.NoError(t, db.Raw("SELECT id FROM ai.attempt WHERE request_id=?", quote.OperationID).Row().Scan(&attempt))
				evidence := pg.Reconciliation{Request: quote.OperationID, Attempt: attempt, Reference: "video-billing-fixture", Reason: "verified original task usage", Usage: &domain.Usage{Output: 85000}}
				wrong := evidence
				wrong.Reference = "another-task"
				_, err = store.Reconcile(t.Context(), wrong)
				require.ErrorIs(t, err, domain.ErrConflict)
				resolved, err := store.Reconcile(t.Context(), evidence)
				require.NoError(t, err)
				require.EqualValues(t, 85, resolved.Charged)
				require.EqualValues(t, 2, resolved.Released)
				replayed, err := store.Reconcile(t.Context(), evidence)
				require.NoError(t, err)
				require.Equal(t, resolved, replayed)
			} else {
				require.EqualValues(t, 1, charges)
			}
			require.Equal(t, 1, submissions)
			require.Equal(t, 1, polls)
			if tc.name == "wait-for-member" {
				// The extra seven credits were charged after the original hold.
				// A correction must restore both charges without reopening that hold.
				ctx := t.Context()
				_, _, _, operator := fixture(t, 30)
				entrypointProject(t, db, operator)
				entrypointSession(t, db, operator)
				require.NoError(t, db.Exec("UPDATE identity.user_session SET reauth_at=clock_timestamp(),reauth_epoch=credential_revision WHERE id=?", operator.SessionID).Error)
				admin := pg.New(db, operator, aigateway.Authority)
				evidence, err := admin.CreditSettlement(ctx, quote.OperationID)
				require.NoError(t, err)
				require.EqualValues(t, 94, evidence.Credits)
				input := domain.CreditCorrectionRequest{SettlementID: evidence.SettlementID, Reason: "核实原单含差额扣费，整单退回"}
				_, err = admin.CorrectCredits(ctx, quote.OperationID, uuid.New(), input, aigateway.CorrectionProof)
				require.NoError(t, err)
				replay, err := store.Settle(ctx, quote.OperationID)
				require.NoError(t, err)
				require.EqualValues(t, 94, replay.Charged)
				page, err := runtime.Wallet(ctx, actor, nil, 20)
				require.NoError(t, err)
				require.Equal(t, "94", page.Member.Available)
				require.Equal(t, "0", page.Member.Spent)
				require.Equal(t, "0", page.Member.Held)
				var available, held int64
				require.NoError(t, db.Raw("SELECT available,held FROM ai.account WHERE scope_id=?", actor.ScopeID).Row().Scan(&available, &held))
				require.EqualValues(t, 100, available)
				require.Zero(t, held)
				updated, err := creation.Task(ctx, actor, project, quote.OperationID)
				require.NoError(t, err)
				require.Equal(t, "refund_confirmed", updated.BillingOutcome.ChargeState)
				require.EqualValues(t, 9400000, *updated.BillingOutcome.RefundedMicros)
				require.Len(t, updated.Outputs, 1)
				require.Equal(t, 1, submissions)
				require.Equal(t, 1, polls)
			}
			if tc.name == "above-estimate" || tc.name == "below-estimate" {
				input.Params = json.RawMessage(`{"duration":4}`)
				for range 2 {
					require.NoError(t, store.Grant(t.Context(), actor.ScopeID, uuid.NewString(), 100))
					next, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
					require.NoError(t, err)
					require.EqualValues(t, 8700000, next.QuoteMicros, "receipts must not override the formula")
					_, err = creation.Confirm(t.Context(), actor, project, next.OperationID, "video-confirm")
					require.NoError(t, err)
					_, err = creation.Execute(t.Context(), taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: next.OperationID.String()})
					require.NoError(t, err)
					for _, kind := range []string{"ai.poll", "ai.deliver", "ai.settle"} {
						_, err = handlers[kind](t.Context(), taskruntime.Job{Kind: kind, BusinessID: next.OperationID.String()})
						require.NoError(t, err, kind)
					}
				}
				require.NoError(t, store.Grant(t.Context(), actor.ScopeID, uuid.NewString(), 87))
				repeat, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
				require.NoError(t, err)
				require.EqualValues(t, 8700000, repeat.QuoteMicros)
				require.Contains(t, string(repeat.QuoteDetail), `"estimated_tokens":86400`)
				_, err = creation.Confirm(t.Context(), actor, project, repeat.OperationID, "video-confirm")
				require.NoError(t, err)
				frozen, err := store.Read(t.Context(), actor.ScopeID, repeat.OperationID)
				require.NoError(t, err)
				require.EqualValues(t, 87, frozen.Held)
				require.Equal(t, 3, submissions, "quote must not call the provider")
				require.Equal(t, 3, polls)
			}
		})
	}
}

func TestVideoTokenQuoteRequiresPublishedGeometry(t *testing.T) {
	d := mediaDispatch(t, "volcengine_ark", "video.generate", "text2video", "synthetic-video")
	d.Call.Model.Price.Output, d.Call.Model.Price.Request = 100000000, 0
	d.Call.Model.MaxOutput = 100000
	d.Call.Model.OutputPolicy = "provider_success_v1"
	d.Call.Model.Parameters = map[string]domain.Parameter{"resolution": {Type: "string", Default: json.RawMessage(`"720p"`)}, "duration": {Type: "integer"}, "ratio": {Type: "string"}}
	require.NoError(t, json.Unmarshal([]byte(`{"video_metering":`+gatewayfixture.VideoBillingProfile+`}`), &d.Call.Model))
	mediaChange(t, &d, func(in *domain.MediaInput) { in.Params["duration"], in.Params["ratio"] = 4, "16:9" })
	_, err := application.Prepare(d.Call.Model, d.Call.Actor, d.Call.Scope, d.Call.Project, uuid.Nil, "video-quote", "test", d.Call.Raw)
	require.NoError(t, err)
	mediaChange(t, &d, func(in *domain.MediaInput) { in.Params["ratio"] = "adaptive" })
	_, err = application.Prepare(d.Call.Model, d.Call.Actor, d.Call.Scope, d.Call.Project, uuid.Nil, "video-quote", "test", d.Call.Raw)
	require.ErrorIs(t, err, domain.ErrInvalid)
}

func TestJimengOriginalVideoDurationBillsOnceAndKeepsSupplierInvoiceSeparate(t *testing.T) {
	output, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=128x128:r=8", "-t", "1.125", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	require.NoError(t, err)
	for _, tc := range []struct {
		mode, model, rate, drivingRole, drivingKind, suffix string
		maxSeconds, maximum, charge, estimatedMicros        int64
		invoice                                             json.Number
	}{
		{"motion", "jimeng_dreamactor_m20_gen_video", "0.4", "driving_video", "video", "_v2", 31, 124, 5, 450000, "0.48"},
		{"avatar", "jimeng_realman_avatar_picture_omni_v15", "1", "driving_audio", "audio", "", 60, 600, 12, 1125000, "1.15"},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			ctx := t.Context()
			db, store, _, actor := fixture(t, 1000)
			project := entrypointProject(t, db, actor)
			adapter := "volcengine_" + tc.mode
			d := mediaDispatch(t, adapter, "video.generate", tc.mode, tc.model)
			m := d.Call.Model
			m.Name, m.OutputPolicy, m.PurchaseCap = "video-"+uuid.NewString(), "provider_success_v1", tc.maximum*100000
			m.Price.Request = 0
			m.Price.MediaTariff = &domain.MediaTariff{Meter: domain.OutputVideoSeconds, Adapter: adapter, UnitPrice: tc.rate, UnitSize: 1, MaxQuantity: tc.maxSeconds}
			require.NoError(t, store.PublishModel(ctx, m))
			route := d.Route
			route.ID, route.Supplier, route.Credential, route.Group, route.Purchase = uuid.New(), uuid.New(), uuid.New(), uuid.NewString(), m.Price
			require.NoError(t, store.PublishRoute(ctx, route, []byte("synthetic"), "fixture", 1, 60))
			const task = "jimeng-original-task"
			var submissions, polls int
			client := mediaClient(func(req *http.Request) (*http.Response, error) {
				require.Equal(t, http.MethodPost, req.Method)
				var payload map[string]any
				require.NoError(t, json.NewDecoder(req.Body).Decode(&payload))
				require.Equal(t, tc.model, payload["req_key"])
				if req.URL.Path == "/api/common/v3/submit_task"+tc.suffix {
					submissions++
					return mediaResponse(200, `{"code":10000,"data":{"task_id":"jimeng-original-task"}}`), nil
				}
				require.Equal(t, "/api/common/v3/get_result"+tc.suffix, req.URL.Path)
				require.Equal(t, task, payload["task_id"])
				polls++
				return mediaResponse(200, `{"code":10000,"data":{"task_id":"jimeng-original-task","status":"done","video_url":"https://fixture.tos-cn-beijing.volces.com/out.mp4"}}`), nil
			}).WithMediaReferences(func(_ context.Context, _ application.Dispatch, refs []domain.Reference) ([]operation.ProviderReference, error) {
				require.Len(t, refs, 2)
				return []operation.ProviderReference{
					{Role: "character_image", MediaKind: "image", URL: "https://fixture.example/portrait.png"},
					{Role: tc.drivingRole, MediaKind: tc.drivingKind, URL: "https://fixture.example/driving"},
				}, nil
			})
			objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}}
			runtime := &aigateway.Runtime{
				DB: db, Objects: fixtureMediaStorage(t, db), ResultDownloads: videoBillingDownload{output},
				MediaArchive: mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{}),
			}
			input := domain.MediaInput{Model: m.Name, Capability: m.Capability, Mode: tc.mode, OutputCount: 1,
				References: []domain.Reference{{ID: uuid.New(), Version: "fixture", Role: "character_image"}, {ID: uuid.New(), Version: "fixture", Role: tc.drivingRole}}}
			raw, err := json.Marshal(input)
			require.NoError(t, err)
			call, err := application.Prepare(m, actor.ID, actor.ScopeID, project, uuid.Nil, uuid.NewString(), "canvas", raw)
			require.NoError(t, err)
			quote, err := store.Quote(ctx, call)
			require.NoError(t, err)
			require.Equal(t, tc.maximum, quote.Credits)
			require.NoError(t, runtime.PinMediaOutput(ctx, db, call))
			d, err = store.Admit(ctx, call)
			require.NoError(t, err)
			require.True(t, d.Send)
			receipt, err := client.Send(ctx, d, nil)
			require.NoError(t, err)
			require.True(t, receipt.Pending)
			_, err = store.SavePending(ctx, d, receipt)
			require.NoError(t, err)
			d.PollTask = receipt.UpstreamID
			require.Equal(t, task, d.PollTask)
			receipt, err = client.Send(ctx, d, nil)
			require.NoError(t, err)
			require.NoError(t, store.SaveReceipt(ctx, call.ID, d.Attempt, receipt))
			held, err := store.Settle(ctx, call.ID)
			require.NoError(t, err)
			require.Equal(t, tc.maximum, held.Held)
			require.Zero(t, held.Charged)
			require.NoError(t, runtime.Deliver(ctx, call.ID))
			paid, err := store.Settle(ctx, call.ID)
			require.NoError(t, err)
			require.Equal(t, "settled", paid.State)
			require.Equal(t, tc.charge, paid.Charged)
			require.Equal(t, tc.maximum-tc.charge, paid.Released)
			require.EqualValues(t, 1125, paid.Receipt.Usage.VideoDurationMS)
			require.Equal(t, tc.estimatedMicros, paid.Receipt.PurchaseMicros)
			require.True(t, paid.Receipt.PurchaseEstimated)
			repeated, err := store.Settle(ctx, call.ID)
			require.NoError(t, err)
			require.Equal(t, paid, repeated)
			evidence := pg.Reconciliation{Request: call.ID, Attempt: d.Attempt, Reference: task, Reason: "original supplier invoice", Usage: &domain.Usage{ProviderAmount: tc.invoice}}
			reconciled, err := store.Reconcile(ctx, evidence)
			require.NoError(t, err)
			require.False(t, reconciled.Receipt.PurchaseEstimated)
			invoiceMicros, err := domain.CNYInvoiceMicros(string(tc.invoice))
			require.NoError(t, err)
			require.Equal(t, invoiceMicros, reconciled.Receipt.PurchaseMicros)
			require.Equal(t, paid.Charged, reconciled.Charged)
			repeated, err = store.Reconcile(ctx, evidence)
			require.NoError(t, err)
			require.Equal(t, reconciled, repeated)
			var charges int64
			require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'", call.ID).Row().Scan(&charges))
			require.EqualValues(t, 1, charges)
			require.Equal(t, 1, submissions)
			require.Equal(t, 1, polls)
		})
	}
}

func TestReleasedCreationQuote(t *testing.T) {
	f := mediaReviews(t, "doubao-seedance-2-6-261215")
	ctx := t.Context()
	m := f.publishMedia(ctx, t)
	project := entrypointProject(t, f.db, f.actor)
	version, mode := m.VersionID().String(), "text2video"
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: f.db}, Authorize: f.auth}
	for _, tc := range []struct {
		res, credits string
		tokens       int64
	}{{"720p", "76", 108000}, {"1080p", "188", 243000}, {"4k", "302", 972000}} {
		d := prompt.Draft{SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{"duration": float64(5), "resolution": tc.res, "ratio": "16:9"}, Document: prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph"}}}, References: []prompt.Reference{}, LabelState: prompt.LabelState{HighWater: map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0}, Allocations: map[string]prompt.LabelAllocation{}}}
		e, err := c.Estimate(ctx, f.actor, project, d)
		require.NoError(t, err)
		require.Equal(t, tc.credits, e.Credits)
		require.Equal(t, fmt.Sprint(tc.tokens), e.Quantity)
		params, err := json.Marshal(d.Params)
		require.NoError(t, err)
		q, err := c.Quote(ctx, f.actor, project, uuid.NewString(), operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, Mode: mode, Prompt: "Fixture", Params: params, OutputCount: 1})
		require.NoError(t, err)
		require.Contains(t, string(q.QuoteDetail), `"reserved_credits":"`+tc.credits+`"`)
		require.Contains(t, string(q.QuoteDetail), fmt.Sprintf(`"estimated_tokens":%d`, tc.tokens))
	}
}

func verifyImageQuote(t *testing.T, f *releaseFixture, m domain.Model) {
	t.Helper()
	ctx := t.Context()
	project := entrypointProject(t, f.db, f.actor)
	version, mode := m.VersionID().String(), "text2image"
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: f.db}, Authorize: f.auth}
	d := prompt.Draft{SchemaVersion: 1, ModelVersion: &version, Mode: &mode, Params: map[string]any{"size": "1024x1024", "quality": "medium"}, Document: prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph"}}}, References: []prompt.Reference{}, LabelState: prompt.LabelState{HighWater: map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0}, Allocations: map[string]prompt.LabelAllocation{}}}
	e, err := c.Estimate(ctx, f.actor, project, d)
	require.NoError(t, err)

	require.Equal(t, "estimate", e.Kind)
	params, err := json.Marshal(d.Params)
	require.NoError(t, err)
	q, err := c.Quote(ctx, f.actor, project, uuid.NewString(), operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, Mode: mode, Prompt: "Fixture", Params: params, OutputCount: 1})
	require.NoError(t, err)
	require.Contains(t, string(q.QuoteDetail), `"reserved_credits":"`+e.Credits+`"`)
}

func verifyTextQuote(t *testing.T, f *releaseFixture, m domain.Model) {
	t.Helper()
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: f.db}, Authorize: f.auth}
	q, err := c.Quote(t.Context(), f.actor, entrypointProject(t, f.db, f.actor), uuid.NewString(), operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "Fixture", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1})
	require.NoError(t, err)
	require.Positive(t, q.QuoteMicros)
}
