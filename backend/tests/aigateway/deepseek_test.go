package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/ingress"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestDeepSeekDirect(t *testing.T) {
	t.Run("flash", func(t *testing.T) { checkDirect(t, "deepseek-flash", 2224000, 5608) })
	t.Run("pro", func(t *testing.T) { checkDirect(t, "deepseek-v4-pro", 9525000, 20760) })
}

func checkDirect(t *testing.T, upstream string, example, peak int64) {
	ctx := t.Context()
	f := newReleaseAccount(t)
	_, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{Name: f.name, PresetID: "deepseek", APIFormat: "openai", BaseURL: "https://api.deepseek.com/v1", APIKey: "fixture", QuotaGroup: uuid.NewString(), SelectedModels: []gwmodel.ChannelModelSelection{{LogicalCode: f.name, UpstreamModelID: upstream, Capability: "chat", Enabled: true, Protocol: "openai_chat"}}})
	require.NoError(t, err)
	list, err := f.catalog.ListLogicalModels(ctx, false)
	require.NoError(t, err)
	in := pg.DirectReview{Multiplier: "1", Input: 890000, Cached: 100000, Output: 55000}
	for _, m := range list {
		if m.Code == f.name {
			require.False(t, m.Available)
			require.Empty(t, m.Routes)
			require.Len(t, m.ConfiguredRoutes, 1)
			require.True(t, m.ConfiguredRoutes[0].CanReviewText)
			in.ModelID = m.ID
			in.RouteID = m.ConfiguredRoutes[0].ID
		}
	}
	key := make([]byte, 32)
	preview, err := f.store.PreviewDirect(ctx, in, key)
	require.NoError(t, err)
	require.EqualValues(t, (example+99999)/100000, preview.Peak.Credits)
	require.EqualValues(t, (example/2+99999)/100000, preview.OffPeak.Credits)
	require.EqualValues(t, example, preview.Peak.SaleMicros)
	verify := func(context.Context, domain.Route) ([]string, error) { return []string{upstream}, nil }
	_, err = f.store.ConfirmDirect(ctx, preview.Confirmation, key, func(context.Context, domain.Route) ([]string, error) { return []string{"deepseek-flash-other"}, nil })
	require.ErrorIs(t, err, domain.ErrProviderKeyScope)
	in.Multiplier = "10"
	next, err := f.store.PreviewDirect(ctx, in, key)
	require.NoError(t, err)
	tampered := next.Confirmation
	tampered.Review.Multiplier = "2"
	_, err = f.store.ConfirmDirect(ctx, tampered, key, verify)
	require.ErrorIs(t, err, domain.ErrConflict)
	err = f.db.Connection(func(conn *gorm.DB) error {
		conn = conn.Session(&gorm.Session{NewDB: true})
		if e := conn.Exec("SET ROLE glowloom_app").Error; e != nil {
			return e
		}
		defer func() { require.NoError(t, conn.Exec("RESET ROLE").Error) }()
		var e error
		f.release, e = pg.New(conn, f.actor, f.auth).ConfirmDirect(ctx, next.Confirmation, key, verify)
		return e
	})
	require.NoError(t, err)
	again, err := f.store.ConfirmDirect(ctx, next.Confirmation, key, verify)
	require.NoError(t, err)
	require.Equal(t, f.release, again)
	_, err = f.store.ConfirmDirect(ctx, preview.Confirmation, key, verify)
	require.ErrorIs(t, err, domain.ErrConflict)
	dsn := os.Getenv("GLOWLOOM_TEST_TEXT_AGENT_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires isolated Agent")
	}
	require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "grant", 100))
	f.token, err = f.store.IssueGrant(ctx, f.actor.ScopeID, []uuid.UUID{in.ModelID}, 50, 600)
	require.NoError(t, err)
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		var data map[string]any
		if json.NewDecoder(r.Body).Decode(&data) != nil || data["model"] != upstream || data["max_tokens"] != float64(4096) || fmt.Sprint(data["thinking"]) != "map[type:disabled]" || data["service_tier"] != nil || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("invalid direct payload", data)
			w.WriteHeader(400)
			return
		}
		meta := fmt.Sprintf(`"id":"ds-%d","model":%q,"created":1797831000`, n, upstream)
		usage := `"usage":{"prompt_tokens":1000,"prompt_cache_hit_tokens":200,"prompt_cache_miss_tokens":800,"completion_tokens":500,"total_tokens":1500}`
		if n == 3 {
			usage = `"usage":{"prompt_tokens":1000,"completion_tokens":500,"total_tokens":1500}`
		}
		if data["stream"] == true {
			w.Header().Set("Content-Type", "text/event-stream")
			if _, err := fmt.Fprintf(w, "data: {%s,\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"proof\"},\"finish_reason\":\"stop\"}]}\n\ndata: {%s,\"choices\":[],%s}\n\ndata: [DONE]\n\n", meta, meta, usage); err != nil {
				t.Errorf("write mock response: %v", err)
			}
		} else {
			w.Header().Set("Content-Type", "application/json")
			if _, err := fmt.Fprintf(w, `{%s,"object":"chat.completion","choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"proof"}}],%s}`, meta, usage); err != nil {
				t.Errorf("write mock response: %v", err)
			}
		}
	}))
	defer srv.Close()
	client := startReleaseAgent(ctx, t, dsn, srv.URL)
	defer func() { require.NoError(t, client.Close()) }()
	h := f.router(client)
	for _, stream := range []bool{false, true} {
		k := uuid.NewString()
		body := f.body("hello", stream)
		w := sdkRequest(ctx, h, chatPath, k, body, f.token)
		require.Equal(t, 200, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), "proof")
		require.Equal(t, w.Body.String(), sdkRequest(ctx, h, chatPath, k, body, f.token).Body.String())
		var held, paid, back, cost, lines int64
		require.NoError(t, f.db.Raw(`SELECT h.amount,h.charged,h.released,(a.receipt->>'purchase_micros')::bigint,(SELECT count(*) FROM ai.charge_line WHERE attempt_id=a.id) FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id JOIN ai.hold h ON h.request_id=r.id WHERE r.id=? AND r.state='settled' AND r.release_id=?`, w.Header().Get("X-Glowloom-Request-Id"), f.release).Row().Scan(&held, &paid, &back, &cost, &lines))
		t.Log(stream, held, paid, back, cost, lines)
		require.EqualValues(t, (cost*10+99999)/100000, paid)
		require.Positive(t, back)
		require.Equal(t, held, paid+back)
		require.Contains(t, []int64{peak, peak / 2}, cost)
		require.EqualValues(t, 6, lines)
	}
	k := uuid.NewString()
	body := f.body("missing cache evidence", false)
	w := sdkRequest(ctx, h, chatPath, k, body, f.token)
	require.NotEqual(t, 200, w.Code)
	var pending bool
	require.NoError(t, f.db.Raw(`SELECT r.state='unknown' AND h.charged=0 AND h.released=0 FROM ai.request r JOIN ai.hold h ON h.request_id=r.id WHERE r.idempotency_key=?`, k).Row().Scan(&pending))
	require.True(t, pending)
	sdkRequest(ctx, h, chatPath, k, body, f.token)
	require.EqualValues(t, 3, calls.Load())
}

func TestDeepSeekReleaseCalendar(t *testing.T) {
	for _, test := range []struct {
		date string
		off  bool
	}{
		{"2027-01-04T09:00:00+08:00", false}, {"2027-01-04T12:00:00+08:00", true},
		{"2027-02-05T10:00:00+08:00", true}, {"2027-02-14T10:00:00+08:00", true},
		{"2027-06-09T14:00:00+08:00", true}, {"2027-06-10T14:00:00+08:00", false},
	} {
		at, err := time.Parse(time.RFC3339, test.date)
		require.NoError(t, err)
		off, err := catalogdomain.DeepSeekOffPeakThrough2027(at)
		require.NoError(t, err)
		require.Equal(t, test.off, off)
		_, err = catalogdomain.DeepSeekOffPeak2026(at)
		require.Error(t, err)
	}
	start := time.Date(2027, 1, 4, 3, 59, 0, 0, time.UTC)
	price := domain.Price{TextTariff: &domain.TextTariff{Schedule: catalogdomain.DeepSeekCNThrough2027}}
	_, err := price.TextMetrics(domain.Usage{Input: 1, BillingStartedAt: start, BillingReceivedAt: start.Add(time.Minute)})
	require.ErrorIs(t, err, domain.ErrUnknown)
	_, err = catalogdomain.DeepSeekOffPeakThrough2027(time.Date(2028, 1, 1, 0, 0, 0, 0, time.UTC))
	require.Error(t, err)
}

func TestChannelPriceJSON(t *testing.T) {
	for _, tc := range []struct{ preset, sku, url, format string }{
		{"deepseek", "deepseek-flash", "https://api.deepseek.com/v1", "openai"},
		{"openai", "gpt-6-luna", "https://api.openai.com/v1", "openai"},
		{"volcengine_ark", "doubao-seed-1-6", "https://ark.cn-beijing.volces.com/api/v3", "volcengine_ark"},
	} {
		t.Run(tc.preset, func(t *testing.T) {
			f := newReleaseAccount(t)
			price := &gwmodel.PriceSpec{Currency: "USD", InputPerMillion: 0.3, OutputPerMillion: 1.2}
			sel := gwmodel.ChannelModelSelection{LogicalCode: f.name, UpstreamModelID: tc.sku, Capability: "chat", Enabled: true, Protocol: "openai_chat", PurchasePrice: price}
			in := catalog.SaveChannelInput{Name: f.name, PresetID: tc.preset, APIFormat: gwmodel.APIFormat(tc.format), BaseURL: tc.url, APIKey: "fixture", QuotaGroup: uuid.NewString(), SelectedModels: []gwmodel.ChannelModelSelection{sel}}
			for _, rate := range []float64{0.3, 0.7} {
				price.InputPerMillion = rate
				ch, err := f.catalog.SaveChannel(t.Context(), in)
				require.NoError(t, err)
				require.Len(t, ch.SelectedModels, 1)
				require.Equal(t, price, ch.SelectedModels[0].PurchasePrice)
				in.ID = ch.ID
				in.APIKey = ""
			}
			in.SelectedModels[0].PurchasePrice = nil
			ch, err := f.catalog.SaveChannel(t.Context(), in)
			require.NoError(t, err)
			require.Len(t, ch.SelectedModels, 1)
			require.Equal(t, price, ch.SelectedModels[0].PurchasePrice)
			// A later invalid selection must roll back the earlier price update.
			bad := sel
			bad.UpstreamModelID += "-conflict"
			bad.Capability = gwmodel.CapabilityAudio
			in.SelectedModels[0].PurchasePrice = &gwmodel.PriceSpec{Currency: "USD", InputPerMillion: 9}
			in.SelectedModels = append(in.SelectedModels, bad)
			_, err = f.catalog.SaveChannel(t.Context(), in)
			require.ErrorIs(t, err, gwmodel.ErrInvalid)
			var saved string
			require.NoError(t, f.db.Raw("SELECT purchase_price_json::text FROM ai.logical_model_route WHERE channel_id=?", ch.ID).Row().Scan(&saved))
			want, err := json.Marshal(price)
			require.NoError(t, err)
			require.JSONEq(t, string(want), saved)

			var modelID uuid.UUID
			require.NoError(t, f.db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&modelID))
			require.NoError(t, f.catalog.DeleteLogicalModel(t.Context(), modelID))
			in.SelectedModels = []gwmodel.ChannelModelSelection{sel}
			restored, err := f.catalog.SaveChannel(t.Context(), in)
			require.NoError(t, err)
			require.Len(t, restored.SelectedModels, 1)
			require.True(t, restored.SelectedModels[0].Enabled)
			require.Equal(t, price, restored.SelectedModels[0].PurchasePrice)
		})
	}
}

func TestChannelQuickHTTP(t *testing.T) {
	for _, tc := range []struct{ preset, sku string }{{"deepseek", "deepseek-flash"}, {"openai", "gpt-6-luna"}, {"volcengine_ark", "doubao-seed-1-6"}} {
		t.Run(tc.preset, func(t *testing.T) {
			f := newReleaseAccount(t)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer fixture" {
					w.WriteHeader(401)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"data":[{"id":%q}]}`, tc.sku)
			}))
			defer upstream.Close()
			fc := adapter.NewFencedClient(true)
			fc.OverrideTransport = upstream.Client().Transport
			handler := ingress.HTTPHandler{Service: &ingress.Service{Store: f.catalog, Discoverer: catalog.NewDiscoverer(fc), AllowLocal: true}}
			router := gin.New()
			handler.RegisterAdmin(router.Group("/api"))
			post := func(path string, body any) *httptest.ResponseRecorder {
				payload, err := json.Marshal(body)
				require.NoError(t, err)
				req := httptest.NewRequestWithContext(t.Context(), "POST", "/api/ai/admin/channels/"+path, bytes.NewReader(payload))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				return rec
			}
			rec := post("quick-connect", ingress.GatewayQuickConnectRequest{Name: f.name, PresetID: tc.preset, BaseURL: upstream.URL, APIKey: "fixture", AllowPrivate: true})
			require.Equal(t, 201, rec.Code, rec.Body.String())
			var out ingress.GatewayQuickConnectResponse
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
			require.Len(t, out.Channel.SelectedModels, 1)
			require.Equal(t, tc.sku, out.Channel.SelectedModels[0].UpstreamModelID)
			rec = post("fetch-models", map[string]any{"channel_id": out.Channel.ID, "preset_id": tc.preset, "allow_private_network": true})
			require.Equal(t, 200, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), tc.sku)
		})
	}
}
