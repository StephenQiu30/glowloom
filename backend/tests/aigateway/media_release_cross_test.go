package aigateway_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Lose the original response between the authenticated Agent and Go, after
// the provider task ID was committed. Recovery has no POST authority.
type lostVideoReply struct {
	provider.MediaGateway
}

func (l lostVideoReply) GenerateMedia(ctx context.Context, req *agentpb.GatewayMediaRequest) (*agentpb.GatewayMediaChunk, error) {
	result, err := l.MediaGateway.GenerateMedia(ctx, req)
	if err == nil && req.TaskID == "" {
		return nil, domain.ErrUnknown
	}
	return result, err
}

func TestMediaReleaseCrossProcess(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated local Agent role, compiled Agent and Redis")
	}
	for _, test := range []struct {
		name, upstream, mode, params                 string
		estimate, authorized, actual, micros, tokens int64
	}{
		{"direct-image", seedreamPro, "text2image", `{"size":"1K"}`, 3, 3, 3, 300000, 0},
		{"direct-video", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 50, 46, 4600000, 100000},
		{"image", seedreamPro, "text2image", `{"size":"1K"}`, 3, 3, 3, 300000, 0},
		{"layers", seedream55, "image_layers", `{"layer_size":"1K","max_layers":8}`, 11, 11, 4, 310000, 0},
		{"supplement", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 51, 5060000, 110000},
		{"agent-batch", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 51, 5060000, 110000},
		{"excess", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 51, 5520000, 120000},
		{"return", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 46, 4600000, 100000},
		{"failed-zero", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 0, 0, 0},
		{"billed-failure", seedance20, "text2video", `{"duration":5,"resolution":"720p","ratio":"16:9"}`, 50, 51, 0, 5060000, 110000},
	} {
		t.Run(test.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
			defer cancel()
			direct := test.name == "direct-image" || test.name == "direct-video"
			var f *releaseFixture
			if direct {
				f, _, _, _, _, _, _ = mediaChannel(t, test.upstream)
			} else {
				f = mediaReviews(t, test.upstream, test.mode)
			}
			var available int64 = 5000
			switch test.name {
			case "supplement":
				available = test.estimate
			case "agent-batch":
				available = 2 * test.estimate
			}
			require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "grant", available))
			project := entrypointProject(t, f.db, f.actor)
			catalog := aigateway.Catalog{DB: f.db}
			list := func() catalogapp.ModelCatalogPage {
				t.Helper()
				page, err := catalog.ListModelsForProject(ctx, f.actor, catalogapp.ListModelsInput{ProjectID: project, ModelKey: f.name, Mode: test.mode})
				require.NoError(t, err)
				return page
			}
			require.Empty(t, list().Models)
			var m domain.Model
			if direct {
				route := f.adminModel(t).ConfiguredRoutes[0]
				key := []byte(uuid.NewString()[:32])
				preview, err := f.store.PreviewMediaRoute(ctx, pg.DirectReview{ModelID: f.cmd.ModelID, RouteID: route.ID, Multiplier: "1"}, key)
				require.NoError(t, err)
				f.release, err = f.store.ConfirmMediaRoute(ctx, preview.Confirmation, key, func(context.Context, domain.Route) ([]string, error) { return []string{test.upstream}, nil })
				require.NoError(t, err)
				m, _, err = pg.PreviewRelease(ctx, f.db, f.release)
				require.NoError(t, err)
				require.ElementsMatch(t, preview.Modes, m.Modes)
			} else {
				m = f.publishMedia(ctx, t)
				require.Equal(t, []string{test.mode}, m.Modes)
			}
			page := list()
			require.Len(t, page.Models, 1)
			require.Equal(t, m.VersionID(), page.Models[0].CurrentVersion.ID)
			require.ElementsMatch(t, m.Modes, page.Models[0].CurrentVersion.Modes)
			require.NotEmpty(t, page.Models[0].CurrentVersion.ParamSchema)
			var submissions, polls atomic.Int32
			video := m.VideoMetering != nil
			layers := test.mode == "image_layers"
			failed := test.name == "billed-failure" || test.name == "failed-zero"
			var output []byte
			if video && !failed {
				var err error
				output, err = exec.CommandContext(ctx, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=1280x720:r=24", "-t", "5", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
				require.NoError(t, err)
			} else if !video {
				var buf bytes.Buffer
				require.NoError(t, png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 1024, 1024))))
				output = buf.Bytes()
			}
			videoTaskID := func(seq int32) string {
				if seq <= 1 {
					return "local-task"
				}
				return "local-task-" + strconv.Itoa(int(seq))
			}
			local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("X-Request-Id", "local-proof")
				assert.Equal(t, "Bearer isolated-media-fixture", r.Header.Get("Authorization"))
				if r.Method == http.MethodGet {
					polls.Add(1)
					task := videoTaskID(submissions.Load())
					assert.Equal(t, "/api/v3/contents/generations/tasks/"+task, r.URL.Path)
					if test.name == "failed-zero" {
						_, _ = w.Write([]byte(`{"id":"local-task","status":"failed"}`))
						return
					}
					if failed {
						_, _ = w.Write([]byte(`{"id":"local-task","status":"failed","usage":{"completion_tokens":` + strconv.FormatInt(test.tokens, 10) + `}}`))
						return
					}
					tokens := test.tokens
					switch submissions.Load() {
					case 2:
						tokens = 100000
					case 3:
						tokens = 115000
					}
					_, _ = w.Write([]byte(`{"id":"` + task + `","status":"succeeded","content":{"video_url":"https://fixture.tos-cn-beijing.volces.com/out.mp4"},"usage":{"completion_tokens":` + strconv.FormatInt(tokens, 10) + `}}`))
					return
				}
				submissions.Add(1)
				var req map[string]any
				assert.NoError(t, json.NewDecoder(r.Body).Decode(&req))
				assert.Equal(t, test.upstream, req["model"])
				if video {
					assert.Equal(t, "/api/v3/contents/generations/tasks", r.URL.Path)
					assert.EqualValues(t, 5, req["duration"])
					assert.Equal(t, "720p", req["resolution"])
					_, _ = w.Write([]byte(`{"id":"` + videoTaskID(submissions.Load()) + `"}`))
				} else {
					assert.Equal(t, "/api/v3/images/generations", r.URL.Path)
					assert.Equal(t, "1K", req["size"])
					if layers {
						assert.Equal(t, true, req["layer_decomposition"])
						assert.Len(t, req["image"], 1)
						assert.NotContains(t, req, "max_layers")
						assert.Equal(t, map[string]any{"max_images": float64(8), "text_recognition": false}, req["layer_decomposition_options"])
						_, _ = w.Write([]byte(`{"model":"` + test.upstream + `","data":[{"size":"1024x1024","url":"https://fixture.tos-cn-beijing.volces.com/base.png"},{"size":"1024x1024","url":"https://fixture.tos-cn-beijing.volces.com/layer.png"}],"usage":{"generated_images":2,"input_images":1}}`))
						return
					}
					_, _ = w.Write([]byte(`{"created":1700000000,"model":"` + test.upstream + `","data":[{"size":"1024x1024","b64_json":"` + base64.StdEncoding.EncodeToString(output) + `"}],"usage":{"generated_images":1}}`))
				}
			}))
			defer local.Close()
			client := startReleaseAgent(ctx, t, dsn, local.URL)
			defer func() { require.NoError(t, client.Close()) }()
			var mediaGateway provider.MediaGateway = client
			if test.name == "return" {
				mediaGateway = lostVideoReply{client}
			}
			objects := &durableBytes{t: t, db: f.db, routes: pgmedia.NewStorageRoutes(f.db), files: map[string][]byte{}}
			transport := provider.New(nil, nil).WithMediaGateway(mediaGateway)
			var refID uuid.UUID
			if layers {
				transport = transport.WithMediaReferences(func(_ context.Context, d application.Dispatch, refs []domain.Reference) ([]operation.ProviderReference, error) {
					require.Equal(t, project, d.Call.Project)
					require.Len(t, refs, 1)
					require.Equal(t, refID, refs[0].ID)
					require.NotEmpty(t, refs[0].Version)
					return []operation.ProviderReference{{MediaKind: "image", Role: refs[0].Role, ImageBytes: output}}, nil
				})
			}
			r := &aigateway.Runtime{DB: f.db, Objects: fixtureMediaStorage(t, f.db), AgentGateway: client,
				Provider:        aigateway.NewAgentGatewayProvider(client, nil, transport).WithChannelKeys(f.catalog),
				ResultDownloads: presetMediaDownload{image: output, video: output},
				MediaArchive:    mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{}),
			}
			if test.name == "agent-batch" {
				approveAndSettleVideoBatch(t, f, m, project, r)
				f.checkLedger(t)
				require.EqualValues(t, 2, submissions.Load())
				require.EqualValues(t, 2, polls.Load())
				return
			}
			creation := aigateway.Creation{Runtime: r, Authorize: f.auth}
			input := operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, ExpectedModelVersion: m.VersionID(), Mode: test.mode, Prompt: "local fixture", Params: json.RawMessage(test.params), OutputCount: 1}
			if layers {
				refID = presetReference(t, f.db, project, "image", "source.png", "image/png", output, 1024, 1024)
				input.MediaInputs = []operationhttp.QuoteMediaInput{{Role: "reference_image", MediaAssetID: refID}}
				input.Prompt = ""
			}
			quote, err := creation.Quote(ctx, f.actor, project, uuid.NewString(), input)
			require.NoError(t, err)
			require.True(t, quote.Confirmable, string(quote.QuoteDetail))
			var quoteDetail map[string]any
			require.NoError(t, json.Unmarshal(quote.QuoteDetail, &quoteDetail))
			require.NotContains(t, quoteDetail, "purchase")
			switch {
			case video:
				require.Equal(t, "46", quoteDetail["sale_unit_cny"])
				require.NotContains(t, quoteDetail, "unit_price_micros")
			case layers:
				require.Equal(t, "0.13", quoteDetail["sale_unit_cny"])
				require.EqualValues(t, 8, quoteDetail["max_outputs"])
				require.EqualValues(t, 1, quoteDetail["reference_image_count"])
				require.EqualValues(t, 0, quoteDetail["free_reference_images"])
				require.Equal(t, "0.05", quoteDetail["reference_unit_cny"])
			default:
				require.Equal(t, "0.3", quoteDetail["sale_unit_cny"])
				require.EqualValues(t, 1, quoteDetail["max_outputs"])
				require.NotContains(t, quoteDetail, "reference_unit_cny")
			}
			wallet := func(available, held int64) {
				t.Helper()
				b, err := f.store.Wallet(ctx, f.actor.ScopeID)
				require.NoError(t, err)
				require.Equal(t, available, b["available"])
				require.Equal(t, held, b["held"])
			}
			id := quote.OperationID
			record := func() domain.Record {
				t.Helper()
				rec, err := f.store.Read(ctx, f.actor.ScopeID, id)
				require.NoError(t, err)
				return rec
			}
			wallet(available, 0)
			for range 2 {
				_, err = creation.Confirm(ctx, f.actor, project, id, "confirm")
				require.NoError(t, err)
			}
			require.Equal(t, test.estimate, record().Held, string(quote.QuoteDetail))
			require.Equal(t, test.authorized, record().Authorized)
			require.Contains(t, string(quote.QuoteDetail), `"authorized_credits":"`+strconv.FormatInt(test.authorized, 10)+`"`)
			wallet(available-test.estimate, test.estimate)
			_, err = creation.Execute(ctx, taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: id.String()})
			require.NoError(t, err)
			require.EqualValues(t, 1, submissions.Load(), record().State)
			handlers := map[string]taskruntime.Handler{}
			r.RegisterWorker(handlers)
			run := func(kind string) {
				t.Helper()
				_, err := handlers[kind](ctx, taskruntime.Job{Kind: kind, BusinessID: id.String()})
				require.NoError(t, err)
			}
			if video {
				require.NoError(t, f.db.Exec(`UPDATE ai.channel_credential SET state='draining' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)`, m.VersionID()).Error)
				require.Empty(t, list().Models)
				if test.name == "return" {
					require.Equal(t, "unknown", record().State)
					wallet(available-test.estimate, test.estimate)
					for range 2 {
						run("ai.recover")
					}
					require.Equal(t, "pending", record().State)
					require.Zero(t, polls.Load(), "technical recovery only reads the original task binding")
					require.EqualValues(t, 1, submissions.Load())
					var taskID string
					require.NoError(t, f.db.Raw("SELECT task_id FROM ai.pending WHERE request_id=?", id).Row().Scan(&taskID))
					require.Equal(t, "local-task", taskID)
				}
				run("ai.poll")
				require.EqualValues(t, 1, polls.Load())
			}
			require.Zero(t, record().Charged)
			if failed {
				require.Equal(t, "released", record().State)
				wallet(available, 0)
			} else {
				require.Equal(t, "received", record().State)
				wallet(available-test.estimate, test.estimate)
				run("ai.deliver")
			}
			if test.name == "supplement" {
				run("ai.settle")
				require.Equal(t, "received", record().State)
				wallet(0, test.estimate)
				var processing int
				require.NoError(t, f.db.Raw(`SELECT count(*) FROM media.media_asset WHERE source_ai_request_id=? AND status='processing'`, id).Row().Scan(&processing))
				require.Equal(t, 1, processing, "no release before the supplement is funded")
				require.NoError(t, f.store.SetBudget(ctx, f.actor.ScopeID, project, test.estimate))
				require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "additional", 1))
				available++
				run("ai.settle")
				require.Equal(t, "received", record().State)
				wallet(1, test.estimate)
				task, err := creation.Task(ctx, f.actor, project, id)
				require.NoError(t, err)
				require.Equal(t, "budget_insufficient", task.BillingOutcome.Reason)
				require.Empty(t, task.Outputs)
				require.NoError(t, f.store.SetBudget(ctx, f.actor.ScopeID, project, test.authorized))
			}
			for range 2 {
				run("ai.settle")
			}
			settled := record()
			if test.name == "failed-zero" {
				task, err := creation.Task(ctx, f.actor, project, id)
				require.NoError(t, err)
				require.Equal(t, "unknown", task.BillingOutcome.ProviderSettlementState)
				require.Equal(t, "released", task.BillingOutcome.ChargeState)
				proof := pg.Reconciliation{Request: id, Attempt: uuid.MustParse(settled.Receipt.AgentAttemptID), Reference: settled.Receipt.UpstreamID, Reason: "confirmed no supplier charge", NotCharged: true}
				for range 2 {
					_, err = f.store.Reconcile(ctx, proof)
					require.NoError(t, err)
				}
				task, err = creation.Task(ctx, f.actor, project, id)
				require.NoError(t, err)
				require.Equal(t, "released", task.BillingOutcome.ProviderSettlementState)
				require.Equal(t, "released", task.BillingOutcome.ChargeState)
				wallet(available, 0)
				require.EqualValues(t, 1, submissions.Load())
				f.checkLedger(t)
				return
			}
			task, err := creation.Task(ctx, f.actor, project, id)
			require.NoError(t, err)
			chargeState, providerState, delivered := "settled", "succeeded", 1
			if failed {
				chargeState, providerState, delivered = "released", "failed", 0
				require.Equal(t, "failed", string(task.Status))
				require.Equal(t, "unrecoverable", task.BillingOutcome.DeliveryState)
				require.True(t, settled.Receipt.DeliveryFailed)
				var sales int
				require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.charge_line WHERE attempt_id=? AND side='sale'`, settled.Receipt.AgentAttemptID).Row().Scan(&sales))
				require.Zero(t, sales)
			} else {
				require.Equal(t, (test.micros+99999)/100000-test.actual, settled.Overage)
				require.NotNil(t, settled.SaleMicros)
				require.Equal(t, test.micros, *settled.SaleMicros)
			}
			require.Equal(t, chargeState, settled.State)
			require.Equal(t, chargeState, task.BillingOutcome.ChargeState)
			require.Equal(t, "settled", task.BillingOutcome.ProviderSettlementState)
			require.Equal(t, test.actual*100000, *task.BillingOutcome.ChargedMicros)
			require.Equal(t, max(test.estimate-test.actual, 0)*100000, *task.BillingOutcome.ReleasedMicros)
			outputs := delivered
			if layers {
				outputs = 2
			}
			require.Len(t, task.Outputs, outputs)
			require.Equal(t, test.actual, settled.Charged)
			require.Equal(t, max(test.actual-test.estimate, 0), settled.ExtraCharged)
			require.Equal(t, max(test.estimate-test.actual, 0), settled.Released)
			require.Equal(t, settled.Held+settled.ExtraCharged, settled.Released+settled.Charged)
			require.Equal(t, test.micros, settled.Receipt.PurchaseMicros)
			wallet(available-test.actual, 0)
			if test.name == "supplement" {
				var held, spent int64
				require.NoError(t, f.db.Raw("SELECT held,spent FROM ai.budget WHERE scope_id=? AND id=?", f.actor.ScopeID, project).Row().Scan(&held, &spent))
				require.Zero(t, held)
				require.Equal(t, test.actual, spent)
			}
			require.EqualValues(t, 1, submissions.Load())
			var count int
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM media.media_asset WHERE source_ai_request_id=? AND status='ready'`, id).Row().Scan(&count))
			require.Equal(t, outputs, count)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.usage_fact f JOIN ai.attempt a ON a.id=f.attempt_id WHERE a.request_id=?`, id).Row().Scan(&count))
			require.Positive(t, count)
			logs, err := f.store.RequestLog(ctx, id)
			require.NoError(t, err)
			require.Len(t, logs, 1)
			require.Equal(t, f.name, logs[0].Suppliers)
			detail, err := f.catalog.GetRequestDetail(ctx, id)
			require.NoError(t, err)
			require.NotNil(t, detail.Credits)
			require.Equal(t, test.estimate, detail.Credits.Reserved)
			require.Equal(t, test.authorized, detail.Credits.Authorized)
			require.Zero(t, detail.Credits.Held)
			require.Equal(t, settled.Released, detail.Credits.Released)
			require.Equal(t, settled.ExtraCharged, detail.Credits.ExtraCharged)
			require.Equal(t, settled.Overage, detail.Credits.Overage)
			require.Equal(t, test.actual, detail.ChargedCredits)
			require.Len(t, detail.Attempts, 1)
			require.NotNil(t, detail.Attempts[0].Usage)
			require.NotEmpty(t, detail.Attempts[0].Usage.Metrics)
			require.Equal(t, test.micros, detail.Attempts[0].PurchaseMicros)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM data_center.source_fact WHERE task_id=? AND model_id=? AND kind='purchase' AND status='verified' AND amount=?`, id, m.ID, test.micros).Row().Scan(&count))
			require.Equal(t, 1, count)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM log_center.source_fact WHERE request_id=? AND operation IN ('provider.receipt','provider.video_receipt')`, id).Row().Scan(&count))
			require.Equal(t, 1, count)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.call_cost WHERE request_id=? AND held_micros=0 AND charged_micros=? AND overage_credits=?`, id, test.actual*100000, settled.Overage).Row().Scan(&count))
			require.Equal(t, 1, count)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'`, id).Row().Scan(&count))
			require.Equal(t, delivered, count)
			require.NoError(t, f.db.Raw(`SELECT count(*) FROM agent.gateway_dispatches d JOIN agent.gateway_attempts x ON x.id=d.final_attempt_id
  JOIN ai.attempt a ON a.id=x.id AND a.request_id=d.request_id
  WHERE d.id=? AND d.id=d.freeze_id AND d.model_release_id=? AND x.dispatch_id=d.id AND d.status=? AND d.settlement_status='settled'
  AND x.status=? AND x.provider_request_id=? AND x.raw_usage IS NOT NULL`, id, m.VersionID(), providerState, providerState, settled.Receipt.UpstreamID).Row().Scan(&count))
			require.Equal(t, 1, count)
			if test.name == "excess" {
				// Past receipts affect settlement only. The published 108k forecast remains stable.
				require.NoError(t, f.db.Exec(`UPDATE ai.channel_credential SET state='active' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)`, m.VersionID()).Error)
				for i := 2; i <= 4; i++ {
					next, err := creation.Quote(ctx, f.actor, project, uuid.NewString(), input)
					require.NoError(t, err)
					id = next.OperationID
					_, err = creation.Confirm(ctx, f.actor, project, id, "confirm-"+strconv.Itoa(i))
					require.NoError(t, err)
					if i == 4 {
						require.Contains(t, string(next.QuoteDetail), `"estimated_tokens":108000`)
						require.EqualValues(t, 50, record().Held)
						var estimate, credits, ceiling int64
						require.NoError(t, f.db.Raw("SELECT estimated_video_tokens,estimate_credits,max_credits FROM ai.quote_snapshot WHERE request_id=?", id).Row().Scan(&estimate, &credits, &ceiling))
						require.EqualValues(t, 108000, estimate)
						require.EqualValues(t, 50, credits)
						require.EqualValues(t, 51, ceiling)
					}
					_, err = creation.Execute(ctx, taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: id.String()})
					require.NoError(t, err)
					run("ai.poll")
					run("ai.deliver")
					run("ai.settle")
					require.Equal(t, "settled", record().State)
					require.EqualValues(t, i, submissions.Load())
				}
				require.EqualValues(t, 51, record().Charged)
				require.EqualValues(t, 5, record().Overage)
				wallet(available-51-46-51-51, 0)
			}
			f.checkLedger(t)
		})
	}
}

// A broken response after POST cannot release a hold. A second order refused
// by the same shared quota has proof of no send and must release exactly once.
func TestMediaReleaseCrossProcessSendEvidence(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires an isolated local Agent role, compiled Agent and Redis")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	f := mediaReviews(t, seedreamPro, "text2image")
	require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "grant", 6))
	project := entrypointProject(t, f.db, f.actor)
	m := f.publishMedia(ctx, t)
	require.NoError(t, f.db.Exec("UPDATE ai.channel_credential SET rpm_limit=1 WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)", m.VersionID()).Error)
	var submissions atomic.Int32
	local := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPost, r.Method)
		submissions.Add(1)
		panic(http.ErrAbortHandler)
	}))
	defer local.Close()
	client := startReleaseAgent(ctx, t, dsn, local.URL)
	defer func() { require.NoError(t, client.Close()) }()
	rt := &aigateway.Runtime{DB: f.db, Objects: fixtureMediaStorage(t, f.db), AgentGateway: client, Provider: aigateway.NewAgentGatewayProvider(client, nil, provider.New(nil, nil).WithMediaGateway(client)).WithChannelKeys(f.catalog)}
	creation := aigateway.Creation{Runtime: rt, Authorize: f.auth}
	handlers := map[string]taskruntime.Handler{}
	rt.RegisterWorker(handlers)
	for _, want := range []string{"unknown", "released"} {
		input := operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, ExpectedModelVersion: m.VersionID(), Mode: "text2image", Prompt: want, Params: json.RawMessage(`{"size":"1K"}`), OutputCount: 1}
		quote, err := creation.Quote(ctx, f.actor, project, uuid.NewString(), input)
		require.NoError(t, err)
		require.True(t, quote.Confirmable)
		id := quote.OperationID
		_, err = creation.Confirm(ctx, f.actor, project, id, "confirm")
		require.NoError(t, err)
		for range 2 {
			_, err = creation.Execute(ctx, taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: id.String()})
			require.NoError(t, err)
		}
		rec, err := f.store.Read(ctx, f.actor.ScopeID, id)
		require.NoError(t, err)
		require.Equal(t, want, rec.State)
		detail, err := f.catalog.GetRequestDetail(ctx, id)
		require.NoError(t, err)
		require.NotNil(t, detail.Credits)
		require.EqualValues(t, 3-rec.Released, detail.Credits.Held)
		task, err := creation.Task(ctx, f.actor, project, id)
		require.NoError(t, err)
		require.Equal(t, want, task.BillingOutcome.ChargeState)
		require.Equal(t, want == "unknown", task.BillingOutcome.ReconciliationRequired)
		require.Zero(t, rec.Charged)
		require.EqualValues(t, 1, submissions.Load())
		if want == "released" {
			require.EqualValues(t, 3, rec.Released)
			for range 2 {
				next, err := handlers[pg.SettlementKind](ctx, taskruntime.Job{BusinessID: id.String()})
				require.NoError(t, err)
				require.True(t, next.IsZero())
			}
		} else {
			require.Zero(t, rec.Released)
		}
		var status, settlement string
		require.NoError(t, f.db.Raw("SELECT status,settlement_status FROM agent.gateway_dispatches WHERE id=?", id).Row().Scan(&status, &settlement))
		if want == "released" {
			require.Equal(t, "failed", status)
			require.Equal(t, "settled", settlement)
		} else {
			require.Equal(t, "unknown", status)
			require.Equal(t, "reconciliation_required", settlement)
		}
		b, err := f.store.Wallet(ctx, f.actor.ScopeID)
		require.NoError(t, err)
		require.EqualValues(t, 3, b["held"])
		require.EqualValues(t, 3, b["available"])
	}
	f.checkLedger(t)
}

// Exercise the released non-Ark path, including the authenticated Go -> Agent
// envelope, one HTTP submission, storage, and acknowledgement of the original hold.
func TestReleasedOpenAIImageCrossProcess(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated Agent, Redis and PostgreSQL")
	}
	const model = "gpt-image-2.5-flare"
	ctx := t.Context()
	f, m := publishOpenAIImage(t, model)
	require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "grant", 20))
	project := entrypointProject(t, f.db, f.actor)
	var output bytes.Buffer
	require.NoError(t, png.Encode(&output, image.NewRGBA(image.Rect(0, 0, 1024, 1536))))
	var submissions atomic.Int32
	var trace atomic.Value
	var unavailable atomic.Bool
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		submissions.Add(1)
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, "/v1/images/generations", r.URL.Path)
		assert.Equal(t, "Bearer fixture-image", r.Header.Get("Authorization"))
		trace.Store(r.Header.Get("X-Client-Request-Id"))
		var payload map[string]any
		assert.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		assert.Equal(t, model, payload["model"])
		assert.Equal(t, "1024x1536", payload["size"])
		assert.Equal(t, "medium", payload["quality"])
		assert.Equal(t, float64(1), payload["n"])
		w.Header().Set("Content-Type", "application/json")
		if unavailable.Load() {
			w.Header().Set("X-Request-Id", "req_image_fixture_refused")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"code":"insufficient_quota","message":"secret private upstream text"}}`))
			return
		}
		w.Header().Set("X-Request-Id", "req_image_fixture")
		_, _ = w.Write([]byte(`{"created":1700000000,"data":[{"b64_json":"` + base64.StdEncoding.EncodeToString(output.Bytes()) + `"}],"usage":{"input_tokens":19,"input_tokens_details":{"text_tokens":19,"image_tokens":0},"output_tokens":1173,"total_tokens":1192}}`))
	}))
	defer local.Close()
	client := startReleaseAgent(ctx, t, dsn, local.URL)
	defer func() { require.NoError(t, client.Close()) }()
	objects := &durableBytes{t: t, db: f.db, routes: pgmedia.NewStorageRoutes(f.db), files: map[string][]byte{}}
	runtime := &aigateway.Runtime{
		DB: f.db, Objects: fixtureMediaStorage(t, f.db), AgentGateway: client,
		Provider:        aigateway.NewAgentGatewayProvider(client, nil, provider.New(nil, nil).WithMediaGateway(client)).WithChannelKeys(f.catalog),
		ResultDownloads: presetMediaDownload{image: output.Bytes()},
		MediaArchive:    mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{}),
	}
	creation := aigateway.Creation{Runtime: runtime, Authorize: f.auth}
	input := operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, ExpectedModelVersion: m.VersionID(), Mode: "text2image", Prompt: "Portrait, local fixture", Params: json.RawMessage(`{"size":"1024x1536","quality":"medium"}`), OutputCount: 1}
	quote, err := creation.Quote(ctx, f.actor, project, uuid.NewString(), input)
	require.NoError(t, err)
	require.True(t, quote.Confirmable)
	id := quote.OperationID
	_, err = creation.Confirm(ctx, f.actor, project, id, "confirm")
	require.NoError(t, err)
	for range 2 {
		_, err = creation.Execute(ctx, taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: id.String()})
		require.NoError(t, err)
	}
	rec, err := f.store.Read(ctx, f.actor.ScopeID, id)
	require.NoError(t, err)
	require.EqualValues(t, 1, submissions.Load(), rec.State)
	require.NotNil(t, rec.Receipt)
	require.Equal(t, id.String(), rec.Receipt.AgentDispatchID)
	require.NotEmpty(t, rec.Receipt.AgentAttemptID)
	require.Equal(t, rec.Receipt.AgentAttemptID, trace.Load())
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	for _, kind := range []string{"ai.deliver", pg.SettlementKind, pg.SettlementKind} {
		_, err = handlers[kind](ctx, taskruntime.Job{Kind: kind, BusinessID: id.String()})
		require.NoError(t, err)
	}
	task, err := creation.Task(ctx, f.actor, project, id)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 1)
	require.Equal(t, "settled", task.BillingOutcome.ChargeState)
	require.Equal(t, "settled", task.BillingOutcome.ProviderSettlementState)
	final, err := f.store.Read(ctx, f.actor.ScopeID, id)
	require.NoError(t, err)
	require.Equal(t, "settled", final.State)
	require.Positive(t, final.Charged)
	require.Equal(t, final.Held, final.Charged+final.Released)
	require.Zero(t, final.ExtraCharged)
	require.EqualValues(t, 1, submissions.Load())
	// An error response proves transport, not a payment outcome. Keep
	// bounded diagnostics against the original attempt. No replay or charge.
	unavailable.Store(true)
	another, err := creation.Quote(ctx, f.actor, project, uuid.NewString(), input)
	require.NoError(t, err)
	require.NotEqual(t, id, another.OperationID)
	_, err = creation.Confirm(ctx, f.actor, project, another.OperationID, "unavailable")
	require.NoError(t, err)
	for range 2 {
		_, err = creation.Execute(ctx, taskruntime.Job{Kind: pg.ExecutionKind, BusinessID: another.OperationID.String()})
		require.NoError(t, err)
	}
	waiting, err := f.store.Read(ctx, f.actor.ScopeID, another.OperationID)
	require.NoError(t, err)
	require.Equal(t, "unknown", waiting.State)
	require.Zero(t, waiting.Charged)
	require.Zero(t, waiting.Released)
	require.EqualValues(t, 2, submissions.Load())
	var attempt, reference, finish, settlement string
	require.NoError(t, f.db.Raw(`SELECT a.id, a.provider_request_id, a.finish_reason, d.settlement_status
	  FROM agent.gateway_attempts a JOIN agent.gateway_dispatches d ON d.id=a.dispatch_id
	  WHERE d.id=? AND d.status='unknown' AND a.status='unknown' AND a.raw_usage IS NULL`, another.OperationID).Row().Scan(&attempt, &reference, &finish, &settlement))
	require.Equal(t, attempt, trace.Load())
	require.Equal(t, "req_image_fixture_refused", reference)
	require.Equal(t, "http_429:insufficient_quota", finish)
	require.Equal(t, "reconciliation_required", settlement)
	// Querying the original task must not re-submit, expose provider details,
	// infer a refund, or treat a rate response as a transport failure.
	for range 2 {
		status, err := creation.Task(ctx, f.actor, project, another.OperationID)
		require.NoError(t, err)
		require.Equal(t, "unknown", string(status.Status))
		require.True(t, status.BillingOutcome.ReconciliationRequired)
		require.Equal(t, "charge_unknown", status.BillingOutcome.Reason)
		require.NotNil(t, status.FailureCode)
		require.Equal(t, "provider_insufficient_quota", *status.FailureCode)
		raw, err := json.Marshal(status)
		require.NoError(t, err)
		require.NotContains(t, string(raw), "req_image_fixture_refused")
		require.NotContains(t, string(raw), "secret private upstream text")
	}
	unsent, err := pg.AllAttemptsNotSent(ctx, f.db, another.OperationID)
	require.NoError(t, err)
	require.False(t, unsent)
	unsent, err = pg.AllAttemptsNotSent(ctx, f.db, uuid.New())
	require.NoError(t, err)
	require.False(t, unsent)
	lookup := pg.New(f.db, f.actor, f.auth)
	missing, err := lookup.UnknownImageAttempt(ctx, another.OperationID)
	require.NoError(t, err)
	require.NotEqual(t, uuid.Nil, missing.Attempt)
	for _, change := range []func(*agentpb.GatewayMediaDispatch){
		func(b *agentpb.GatewayMediaDispatch) { b.Identity.ActorID = uuid.NewString() },
		func(b *agentpb.GatewayMediaDispatch) { b.Identity.ScopeID = uuid.NewString() },
		func(b *agentpb.GatewayMediaDispatch) { b.Identity.ProjectID = uuid.NewString() },
		func(b *agentpb.GatewayMediaDispatch) { b.AttemptID = uuid.NewString() },
		func(b *agentpb.GatewayMediaDispatch) { b.ModelReleaseID = uuid.NewString() },
		func(b *agentpb.GatewayMediaDispatch) { b.RequestID = id.String() },
	} {
		binding := provider.MediaBinding(missing)
		change(binding)
		code, err := client.GetImageFailure(ctx, binding)
		require.NoError(t, err)
		require.Empty(t, code)
	}
	// An unavailable diagnostic leaves the original order and bill readable.
	offline := aigateway.Creation{Runtime: &aigateway.Runtime{DB: f.db}, Authorize: f.auth}
	original, err := offline.Task(ctx, f.actor, project, another.OperationID)
	require.NoError(t, err)
	require.Nil(t, original.FailureCode)
	require.True(t, original.BillingOutcome.ReconciliationRequired)
	require.EqualValues(t, 2, submissions.Load())
	f.checkLedger(t)
}
