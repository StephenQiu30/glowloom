package aigateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewayhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwcrypto "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/crypto"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type releaseFixture struct {
	db          *gorm.DB
	store       *pg.Store
	actor       identity.Principal
	catalog     *catalog.Store
	auth        pg.Authority
	name, token string
	cmd         pg.ModelPublication
	release     uuid.UUID
}

func newReleaseAccount(t *testing.T) *releaseFixture {
	t.Helper()
	db, _, actor := accountFixture(t)
	entrypointSession(t, db, actor)
	require.NoError(t, db.Exec(`UPDATE identity."user" SET email_key=?,email_verified_at=clock_timestamp() WHERE id=?`, actor.ID.String()+"@fixture.invalid", actor.ID).Error)
	auth := aigateway.Authority
	ring, err := gwcrypto.NewKeyring("", uuid.NewString())
	require.NoError(t, err)
	f := &releaseFixture{db: db, actor: actor, auth: auth, store: pg.New(db, actor, auth), catalog: catalog.NewStore(db, ring).WithPublication(aigateway.PublicationReader), name: "text-" + uuid.NewString()}
	return f
}

func newRelease(t *testing.T) *releaseFixture {
	t.Helper()
	return newTextRelease(t, false)
}

func newTextRelease(t *testing.T, piTools bool) *releaseFixture {
	t.Helper()
	f := newReleaseAccount(t)
	ctx, db, actor := t.Context(), f.db, f.actor
	ch, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{
		Name: f.name, PresetID: "openai", APIFormat: "openai", BaseURL: "https://api.openai.com/v1",
		APIKey: "isolated-text-fixture", QuotaGroup: uuid.NewString(), MaxConcurrency: 1, RPMLimit: 10,
		SelectedModels: []gwmodel.ChannelModelSelection{{LogicalCode: f.name, UpstreamModelID: "gpt-4o", Capability: "chat", Enabled: true, Protocol: "openai_chat"}},
	})
	require.NoError(t, err)
	f.cmd = pg.ModelPublication{VerificationID: uuid.New(), SaleVersionID: uuid.New(), PurchaseVersionID: uuid.New()}
	require.NoError(t, db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&f.cmd.ModelID))
	// Use an isolated revision of the published sample so the fixture can
	// continue testing after the actual upstream retirement date.
	revision, reference, mode := uuid.New(), uuid.New(), uuid.New()
	exec := func(sql string, args ...any) {
		t.Helper()
		q := db.Exec(sql, args...)
		require.NoError(t, q.Error)
		require.EqualValues(t, 1, q.RowsAffected)
	}
	const seed = "c7448f85-7e52-4673-a2e2-cf832c415405"
	exec(`INSERT INTO catalog.upstream_revision(id,upstream_model_id,snapshot_key,source_id,response_model)
 SELECT ?,upstream_model_id,?,source_id,response_model FROM catalog.upstream_revision WHERE id=?`, revision, f.name, seed)
	exec(`INSERT INTO catalog.text_profile SELECT ?,context_tokens,max_output_tokens,supports_stream,supports_tools,supports_images,parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences FROM catalog.text_profile WHERE upstream_revision_id=?`, revision, seed)
	exec(`INSERT INTO catalog.reference_tariff SELECT ?,?,source_id,service_tier,currency,input_rate,cached_rate,output_rate FROM catalog.reference_tariff WHERE upstream_revision_id=?`, reference, revision, seed)
	exec(`INSERT INTO ai.mode_spec SELECT ?,active_revision_id,?,'chat','openai_chat_text_v1',8192,4096,true,? FROM ai.logical_model WHERE id=?`, mode, revision, piTools, f.cmd.ModelID)
	exec(`INSERT INTO ai.route_verification SELECT ?,?,r.id,r.channel_id,c.id,c.key_fingerprint,ch.base_url,r.upstream_model_id,c.quota_group,
 'isolated',now(),now()+interval '1 hour' FROM ai.logical_model_route r JOIN ai.channel ch ON ch.id=r.channel_id
 JOIN ai.channel_credential c ON c.channel_id=r.channel_id WHERE ch.id=?`, f.cmd.VerificationID, mode, ch.ID)
	exec(`INSERT INTO ai.tariff_version VALUES(?,'purchase',NULL,?,?,1,now(),now()+interval '1 hour','USD',7,1,1,'test purchase')`, f.cmd.PurchaseVersionID, f.cmd.VerificationID, reference)
	exec(`INSERT INTO ai.tariff_version VALUES(?,'sale',?,NULL,?,1,now(),now()+interval '1 hour','USD',7,2,1,'test sale')`, f.cmd.SaleVersionID, mode, reference)
	for _, v := range []uuid.UUID{f.cmd.PurchaseVersionID, f.cmd.SaleVersionID} {
		q := db.Exec(`INSERT INTO ai.tariff_item(tariff_version_id,metric,rate)
 SELECT ?,metric,rate FROM catalog.reference_tariff t CROSS JOIN LATERAL
 (VALUES ('input',t.input_rate),('cached_input',t.cached_rate),('output',t.output_rate)) x(metric,rate) WHERE t.id=?`, v, reference)
		require.NoError(t, q.Error)
		require.EqualValues(t, 3, q.RowsAffected)
	}
	f.release, err = f.store.PublishTextRelease(ctx, f.cmd)
	require.NoError(t, err)
	require.NoError(t, f.store.Grant(ctx, actor.ScopeID, "grant", 100))
	f.token, err = f.store.IssueGrant(ctx, actor.ScopeID, []uuid.UUID{f.cmd.ModelID}, 50, 600)
	require.NoError(t, err)
	return f
}

func (f *releaseFixture) router(gateway aigateway.AgentGatewayTransport) http.Handler {
	p := aigateway.NewAgentGatewayProvider(gateway, nil, nil).WithChannelKeys(f.catalog)
	engine := gin.New()
	gatewayhttp.New(f.db, f.auth, p, nil).RegisterText(engine.Group("/api"))
	return engine
}
func (f *releaseFixture) body(text string, stream bool) string {
	return fmt.Sprintf(`{"model":%q,"messages":[{"role":"user","content":%q}],"temperature":0,"top_p":0.9,"stop":["STOP"],"max_completion_tokens":4096,"stream":%t}`, f.name, text, stream)
}

func sdkRequest(ctx context.Context, h http.Handler, path, key, body, token string) *httptest.ResponseRecorder {
	method := http.MethodPost
	if body == "" {
		method = http.MethodGet
	}
	req := httptest.NewRequestWithContext(ctx, method, "/api/ai/"+path, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Idempotency-Key", key)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

type testTextTransport struct {
	aigateway.AgentGatewayTransport
	count atomic.Int32
	send  func(*agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error)
}

func (t *testTextTransport) GenerateText(_ context.Context, r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
	t.count.Add(1)
	return t.send(r)
}
func (t *testTextTransport) StreamText(_ context.Context, r *agentpb.GatewayTextRequest, fn func(*agentpb.GatewayStreamFrame) error) error {
	t.count.Add(1)
	if err := fn(&agentpb.GatewayStreamFrame{FrameType: "text_delta", TextDelta: "test"}); err != nil {
		return err
	}
	resp, err := t.send(r)
	if err != nil {
		return err
	}
	return fn(&agentpb.GatewayStreamFrame{FrameType: "finish", DispatchID: resp.DispatchID, AttemptID: resp.AttemptID, ProviderRequestID: resp.ProviderRequestID, FinishReason: resp.FinishReason, RawUsageJSON: resp.RawUsageJSON, Usage: resp.Usage})
}
func textResult(r *agentpb.GatewayTextRequest) *agentpb.GatewayTextResponse {
	return &agentpb.GatewayTextResponse{DispatchID: r.GetFreezeID(), AttemptID: r.GetCandidates()[0].GetAuthorizedAttemptID(), RawUsageJSON: []byte(`{"model":"gpt-4o","service_tier":"default","prompt_tokens":1000,"cached_tokens":200,"completion_tokens":500,"total_tokens":1500}`), ProviderRequestID: "upstream-test", Text: "test", FinishReason: "stop",
		Usage: &agentpb.GatewayNormalizedUsage{Source: "provider_usage", InputTokens: 1000, CachedInputTokens: 200, OutputTokens: 500, TotalTokens: 1500}}
}

const chatPath = "chat/completions"

func TestTextReleaseSDK(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	transport := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
		require.Equal(t, f.release.String(), r.ModelReleaseID)
		require.Equal(t, r.RequestID, r.FreezeID)
		require.Empty(t, r.RunID)
		require.Equal(t, f.actor.OrgID.String(), r.Identity.OrgID)
		require.Len(t, r.Candidates, 1)
		require.Equal(t, "gpt-4o", r.Candidates[0].UpstreamModelID)
		require.Equal(t, "isolated-text-fixture", r.Candidates[0].APIKey)
		require.Equal(t, []string{"STOP"}, r.StopSequences)
		require.Equal(t, 0.9, r.GetTopP())
		require.NotNil(t, r.Temperature)
		var held int64
		require.NoError(t, f.db.Raw("SELECT held FROM ai.account WHERE scope_id=?", f.actor.ScopeID).Row().Scan(&held))
		require.Greater(t, held, int64(2))
		return textResult(r), nil
	}}
	h := f.router(transport)
	require.Equal(t, 401, sdkRequest(ctx, h, "models", "", "", "").Code)
	list := sdkRequest(ctx, h, "models", "", "", f.token)
	require.Equal(t, 200, list.Code, list.Body.String())
	require.Contains(t, list.Body.String(), f.name)
	require.NotContains(t, list.Body.String(), "isolated-text-fixture")
	require.Contains(t, list.Body.String(), `"sale_cny_per_million"`)
	require.Contains(t, list.Body.String(), `"cached_input":"17.5"`)
	require.NotContains(t, list.Body.String(), "purchase")
	for _, stream := range []bool{false, true} {
		key := uuid.NewString()
		body := f.body("hello", stream)
		quote := sdkRequest(ctx, h, chatPath+"/quote", key, body, f.token)
		require.Equal(t, 200, quote.Code, quote.Body.String())
		var terms gatewayhttp.ChatQuote
		require.NoError(t, json.Unmarshal(quote.Body.Bytes(), &terms))
		require.Equal(t, f.release, terms.ReleaseID)
		require.True(t, terms.Expires.After(time.Now()))
		require.True(t, terms.Expires.Before(time.Now().Add(10*time.Minute)), "quote outlived the grant")
		require.NotContains(t, quote.Body.String(), "available")
		require.NotContains(t, quote.Body.String(), "isolated-text-fixture")
		require.EqualValues(t, 4096, terms.OutputLimit)
		var before int64
		require.NoError(t, f.db.Raw("SELECT held FROM ai.account WHERE scope_id=?", f.actor.ScopeID).Row().Scan(&before))
		require.Zero(t, before)
		first := sdkRequest(ctx, h, chatPath, key, body, f.token)
		require.Equal(t, 200, first.Code, first.Body.String())
		require.Contains(t, first.Body.String(), "test")
		if stream {
			require.Equal(t, 1, strings.Count(first.Body.String(), "[DONE]"))
		}
		replay := sdkRequest(ctx, h, chatPath, key, body, f.token)
		require.Equal(t, 200, replay.Code, replay.Body.String())
		require.Equal(t, first.Body.String(), replay.Body.String())
		require.Equal(t, 409, sdkRequest(ctx, h, chatPath, key, f.body("changed", stream), f.token).Code)
		id := first.Header().Get("X-Glowloom-Request-Id")
		var state string
		var amount, charged, released, cost, lines int64
		require.NoError(t, f.db.Raw(`SELECT r.state,h.amount,h.charged,h.released,(a.receipt->>'purchase_micros')::bigint,
 (SELECT count(*) FROM ai.charge_line WHERE attempt_id=a.id) FROM ai.request r
 JOIN ai.attempt a ON a.request_id=r.id JOIN ai.hold h ON h.request_id=r.id
 JOIN ai.quote_snapshot q ON q.request_id=r.id AND q.max_credits=h.amount
 WHERE r.id=? AND r.release_id=?`, id, f.release).Row().Scan(&state, &amount, &charged, &released, &cost, &lines))
		require.Equal(t, "settled", state)
		require.EqualValues(t, 50750, cost)
		require.EqualValues(t, 2, charged)
		require.EqualValues(t, 6, lines)
		require.Equal(t, amount-charged, released)
		require.Positive(t, released)
		require.Equal(t, terms.OperationID.String(), id)
		require.Equal(t, terms.MaxCredits, amount)
		var exact bool
		require.NoError(t, f.db.Raw(`SELECT sum(l.raw_amount) FILTER(WHERE l.side='purchase') = 0.00725
		 AND sum(l.raw_amount*v.multiplier*v.fx*v.discount) FILTER(WHERE l.side='sale')=0.10150
		 AND sum(f.quantity) FILTER(WHERE l.side='purchase')=1500
		 FROM ai.attempt a JOIN ai.usage_fact f ON f.attempt_id=a.id
		 JOIN ai.charge_line l USING(attempt_id,metric) JOIN ai.tariff_version v ON v.id=l.tariff_version_id
		 WHERE a.request_id=?`, id).Row().Scan(&exact))
		require.True(t, exact)
		detail, err := f.catalog.GetRequestDetail(ctx, terms.OperationID)
		require.NoError(t, err)
		require.Equal(t, f.name, detail.ModelCode)
		require.Equal(t, charged, detail.ChargedCredits)
		require.Len(t, detail.Attempts, 1)
		require.Equal(t, cost, detail.Attempts[0].PurchaseMicros)
		require.NotNil(t, detail.Attempts[0].Usage)
		require.EqualValues(t, 200, detail.Attempts[0].Usage.CachedInputTokens)
		require.EqualValues(t, 1500, detail.Attempts[0].Usage.TotalTokens)
		audit, err := json.Marshal(detail)
		require.NoError(t, err)
		require.NotContains(t, string(audit), "hello")
		require.NotContains(t, string(audit), "isolated-text-fixture")
	}
	require.EqualValues(t, 2, transport.count.Load())
	var available, held, spent int64
	require.NoError(t, f.db.Raw(`SELECT a.available,a.held,b.spent FROM ai.account a JOIN ai.budget b ON b.scope_id=a.scope_id WHERE a.scope_id=?`, f.actor.ScopeID).Row().Scan(&available, &held, &spent))
	require.EqualValues(t, 96, available)
	require.Zero(t, held)
	require.EqualValues(t, 4, spent)
	_, err := f.store.PublishTextRelease(ctx, f.cmd)
	require.ErrorIs(t, err, domain.ErrConflict)
}

func TestTextReleaseConcurrentClaimAndVersionChange(t *testing.T) {
	f := newRelease(t)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	sent, finish := make(chan struct{}), make(chan struct{})
	transport := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
		select {
		case sent <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		select {
		case <-finish:
			return textResult(r), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}}
	first, other := f.router(transport), f.router(transport)
	body, key, previewKey := f.body("concurrent", false), uuid.NewString(), uuid.NewString()
	preview := sdkRequest(ctx, other, chatPath+"/quote", previewKey, body, f.token)
	require.Equal(t, 200, preview.Code, preview.Body.String())
	response := make(chan *httptest.ResponseRecorder, 1)
	go func() { response <- sdkRequest(ctx, first, chatPath, key, body, f.token) }()
	select {
	case <-sent:
	case w := <-response:
		t.Fatalf("expected dispatch, got %d %s", w.Code, w.Body.String())
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	duplicate := sdkRequest(ctx, other, chatPath, key, body, f.token)
	require.Equal(t, 409, duplicate.Code)
	require.Equal(t, 409, sdkRequest(ctx, other, chatPath, key, f.body("changed", false), f.token).Code)
	require.EqualValues(t, 1, transport.count.Load())
	// Republish while the provider is still in flight. No DB lease or lock may
	// span the network, and the old authorization cannot buy the new release.
	changed := f.cmd
	changed.PreviousID = f.release
	changed.SaleVersionID = uuid.New()
	require.NoError(t, f.db.Exec(`INSERT INTO ai.tariff_version
 SELECT ?,'sale',mode_spec_id,NULL,reference_id,2,valid_from,clock_timestamp()+interval '5 minutes',currency,fx,4,discount,approval_ref
 FROM ai.tariff_version WHERE id=?`, changed.SaleVersionID, f.cmd.SaleVersionID).Error)
	require.NoError(t, f.db.Exec(`INSERT INTO ai.tariff_item SELECT ?,metric,unit_quantity,rate
 FROM ai.tariff_item WHERE tariff_version_id=?`, changed.SaleVersionID, f.cmd.SaleVersionID).Error)
	id, err := f.store.PublishTextRelease(ctx, changed)
	require.NoError(t, err)
	require.NotEqual(t, f.release, id)
	require.Equal(t, 409, sdkRequest(ctx, other, chatPath, previewKey, body, f.token).Code)
	var original, updated gatewayhttp.ChatQuote
	require.NoError(t, json.Unmarshal(preview.Body.Bytes(), &original))
	next := sdkRequest(ctx, other, chatPath+"/quote", uuid.NewString(), body, f.token)
	require.Equal(t, 200, next.Code, next.Body.String())
	require.NoError(t, json.Unmarshal(next.Body.Bytes(), &updated))
	require.Equal(t, id, updated.ReleaseID)
	require.InDelta(t, 2*original.EstimatedMicros, updated.EstimatedMicros, 1)
	require.True(t, updated.Expires.Before(time.Now().Add(2*time.Minute)), "quote ignored the tariff cutoff")
	close(finish)
	done := <-response
	require.Equal(t, 200, done.Code, done.Body.String())
	var debit int64
	require.NoError(t, f.db.Raw("SELECT charged FROM ai.hold WHERE request_id=?", done.Header().Get("X-Glowloom-Request-Id")).Row().Scan(&debit))
	require.EqualValues(t, 2, debit, "in-flight request used the replacement price")
	require.NoError(t, f.db.Exec("UPDATE ai.channel_credential SET state='disabled' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)", id).Error)
	require.Equal(t, 503, sdkRequest(ctx, other, chatPath, uuid.NewString(), body, f.token).Code)
	require.NotContains(t, sdkRequest(ctx, other, "models", "", "", f.token).Body.String(), f.name)
	replay := sdkRequest(ctx, other, chatPath, key, body, f.token)
	require.Equal(t, 200, replay.Code)
	require.Equal(t, done.Body.String(), replay.Body.String())
	require.EqualValues(t, 1, transport.count.Load())
	var events int
	require.NoError(t, f.db.Raw(`SELECT count(*) FROM ai.money_event e JOIN ai.request r ON r.id=e.request_id
 WHERE r.scope_id=? AND r.release_id=? AND e.kind IN ('freeze','settle')`, f.actor.ScopeID, f.release).Row().Scan(&events))
	require.Equal(t, 2, events)
}

func TestTextReleaseAuthorizationBeforeSpend(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	tr := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) { return textResult(r), nil }}
	h, body := f.router(tr), f.body("auth", false)
	other, err := f.store.IssueGrant(ctx, f.actor.ScopeID, []uuid.UUID{uuid.New()}, 100, 600)
	require.NoError(t, err)
	for _, path := range []string{chatPath, chatPath + "/quote"} {
		require.Equal(t, 403, sdkRequest(ctx, h, path, uuid.NewString(), body, other).Code)
	}
	small, err := f.store.IssueGrant(ctx, f.actor.ScopeID, []uuid.UUID{f.cmd.ModelID}, 1, 600)
	require.NoError(t, err)
	require.Equal(t, 402, sdkRequest(ctx, h, chatPath, uuid.NewString(), body, small).Code)
	require.Equal(t, 400, sdkRequest(ctx, h, chatPath, "", body, f.token).Code)
	require.Equal(t, 400, sdkRequest(ctx, h, chatPath, uuid.NewString(), strings.Replace(body, `"temperature":0`, `"tools":[]`, 1), f.token).Code)
	key := uuid.NewString()
	require.Equal(t, 200, sdkRequest(ctx, h, chatPath+"/quote", key, body, f.token).Code)
	grant, err := pg.ResolveGrant(ctx, f.db, f.token)
	require.NoError(t, err)
	require.NoError(t, f.store.RevokeGrant(ctx, f.actor.ScopeID, grant.ID))
	require.Equal(t, 401, sdkRequest(ctx, h, chatPath, key, body, f.token).Code)
	// A still unexpired grant cannot outlive its underlying session.
	require.NoError(t, f.db.Exec("UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?", f.actor.SessionID).Error)
	require.Equal(t, 403, sdkRequest(ctx, h, chatPath, uuid.NewString(), body, small).Code)
	_, err = f.store.PublishTextRelease(ctx, f.cmd)
	require.ErrorIs(t, err, domain.ErrForbidden)
	var held, available, calls int64
	require.NoError(t, f.db.Raw(`SELECT held,available,(SELECT count(*) FROM ai.request WHERE scope_id=a.scope_id) FROM ai.account a WHERE scope_id=?`, f.actor.ScopeID).Row().Scan(&held, &available, &calls))
	require.Zero(t, held)
	require.Zero(t, calls)
	require.EqualValues(t, 100, available)
	require.Zero(t, tr.count.Load())
}

func TestTextReleaseFailureAndReconciliation(t *testing.T) {
	// Even with Pi tool support reviewed, the public SDK is text-only.
	f := newTextRelease(t, true)
	ctx := t.Context()
	for _, tc := range []struct {
		name    string
		stream  bool
		failure error
		mutate  func(*agentpb.GatewayTextResponse)
	}{
		{"pre-send", false, application.ErrNotSent, nil},
		{"mid-stream", true, context.Canceled, nil},
		{"wrong-dispatch", false, nil, func(r *agentpb.GatewayTextResponse) { r.DispatchID = uuid.NewString() }},
		{"unexpected-tool", false, nil, func(r *agentpb.GatewayTextResponse) { r.FinishReason = "tool-calls" }},
		{"wrong-attempt", true, nil, func(r *agentpb.GatewayTextResponse) { r.AttemptID = uuid.NewString() }},
		{"no-receipt", false, nil, func(r *agentpb.GatewayTextResponse) { r.ProviderRequestID = "" }},
		{"unexpected-tier", false, nil, func(r *agentpb.GatewayTextResponse) {
			r.RawUsageJSON = []byte(strings.Replace(string(r.RawUsageJSON), "default", "priority", 1))
		}},
		{"unexpected-model", false, nil, func(r *agentpb.GatewayTextResponse) {
			r.RawUsageJSON = []byte(strings.Replace(string(r.RawUsageJSON), "gpt-4o", "gpt-4o-2024-05-13", 1))
		}},
		{"inconsistent-cache", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage.CachedInputTokens = 0 }},
		{"missing-usage", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage = nil }},
		{"unverified-usage", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage.Source = "missing" }},
		{"zero-usage", false, nil, func(r *agentpb.GatewayTextResponse) {
			r.Usage = &agentpb.GatewayNormalizedUsage{Source: "provider_usage"}
		}},
		{"over-bound", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage.OutputTokens = 4097; r.Usage.TotalTokens = 5097 }},
		{"conflicting-total", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage.TotalTokens++ }},
		{"unpriced-cache-write", false, nil, func(r *agentpb.GatewayTextResponse) { r.Usage.CacheWriteTokens = 1 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
				resp := textResult(r)
				if tc.mutate != nil {
					tc.mutate(resp)
				}
				return resp, tc.failure
			}}
			h, key, body := f.router(tr), uuid.NewString(), f.body("fault", tc.stream)
			w := sdkRequest(ctx, h, chatPath, key, body, f.token)
			id := w.Header().Get("X-Glowloom-Request-Id")
			request, err := uuid.Parse(id)
			require.NoError(t, err, w.Body.String())
			replay := sdkRequest(ctx, h, chatPath, key, body, f.token)
			require.Equal(t, 409, replay.Code, replay.Body.String())
			require.EqualValues(t, 1, tr.count.Load())
			var state, attemptState string
			var attempt uuid.UUID
			var held, charged, released, lines int64
			require.NoError(t, f.db.Raw(`SELECT r.state,a.id,a.state,h.amount,h.charged,h.released,
 (SELECT count(*) FROM ai.charge_line WHERE attempt_id=a.id) FROM ai.request r
 JOIN ai.attempt a ON a.request_id=r.id JOIN ai.hold h ON h.request_id=r.id WHERE r.id=?`, id).Row().Scan(&state, &attempt, &attemptState, &held, &charged, &released, &lines))
			require.Zero(t, lines)
			require.Zero(t, charged)
			require.Positive(t, held)
			if errors.Is(tc.failure, application.ErrNotSent) {
				require.Equal(t, 503, w.Code, w.Body.String())
				require.Equal(t, "released", state)
				require.Equal(t, "not_sent", attemptState)
				require.Equal(t, held, released)
				return
			}
			if tc.stream {
				require.Equal(t, 200, w.Code)
				require.Contains(t, w.Body.String(), "ai_result_unknown")
				require.NotContains(t, w.Body.String(), "[DONE]")
			} else {
				require.Equal(t, 409, w.Code, w.Body.String())
			}
			require.Equal(t, "unknown", state)
			require.Equal(t, "unknown", attemptState)
			require.Zero(t, released)
			proof := pg.Reconciliation{Request: request, Attempt: attempt, Reference: "fixture-" + id, Reason: "isolated supplier statement", NotCharged: true}
			if tc.stream {
				proof.NotCharged = false
				proof.Usage = &domain.Usage{Input: 1000, CacheRead: 200, Output: 500}
			}
			for i := 0; i < 2; i++ {
				record, err := f.store.Reconcile(ctx, proof)
				require.NoError(t, err)
				if tc.stream {
					require.Equal(t, "settled", record.State)
					require.EqualValues(t, 2, record.Charged)
				} else {
					require.Equal(t, "released", record.State)
				}
			}
			after := sdkRequest(ctx, h, chatPath, key, body, f.token)
			require.Equal(t, 409, after.Code, "a statement is not a recoverable model completion")
			require.NotContains(t, after.Body.String(), "reconciliation_only")
			require.EqualValues(t, 1, tr.count.Load())
		})
	}
	var available, held int64
	require.NoError(t, f.db.Raw("SELECT available,held FROM ai.account WHERE scope_id=?", f.actor.ScopeID).Row().Scan(&available, &held))
	// Two incomplete streams were later reconciled against the supplied invoice counters.
	require.EqualValues(t, 100-2*2, available)
	require.Zero(t, held)
}

func TestTextReleaseWriteFailures(t *testing.T) {
	for _, tc := range []struct {
		name, table, field, expected string
		calls                        int32
	}{
		{"before-send", "quote_snapshot", "", "", 0},
		{"receipt", "attempt", "receipt", "unknown", 1},
		{"settle", "hold", "charged", "received", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newRelease(t)
			tr := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) { return textResult(r), nil }}
			// This callback affects the fixture's connection only.
			var failed atomic.Bool
			fail := func(tx *gorm.DB) {
				if tx.Statement.Table != tc.table {
					return
				}
				if tc.field != "" {
					values, _ := tx.Statement.Dest.(map[string]any)
					if _, ok := values[tc.field]; !ok {
						return
					}
				}
				if failed.CompareAndSwap(false, true) {
					_ = tx.AddError(errors.New("injected write failure"))
				}
			}
			if tc.field == "" {
				require.NoError(t, f.db.Callback().Create().Before("gorm:create").Register("test:fail-write", fail))
			} else {
				require.NoError(t, f.db.Callback().Update().Before("gorm:update").Register("test:fail-write", fail))
			}
			h, key, body := f.router(tr), uuid.NewString(), f.body("write fault", false)
			w := sdkRequest(t.Context(), h, chatPath, key, body, f.token)
			require.True(t, failed.Load())
			require.Equal(t, 500, w.Code, w.Body.String())
			require.EqualValues(t, tc.calls, tr.count.Load())
			var state string
			var held, available, lines, settles int64
			require.NoError(t, f.db.Raw(`SELECT coalesce(r.state,''),b.held,b.available,
 (SELECT count(*) FROM ai.charge_line l JOIN ai.attempt a ON a.id=l.attempt_id WHERE a.request_id=r.id),
 (SELECT count(*) FROM ai.money_event e WHERE e.request_id=r.id AND e.kind='settle')
 FROM ai.account b LEFT JOIN ai.request r ON b.scope_id=r.scope_id AND r.idempotency_key=? WHERE b.scope_id=?`, key, f.actor.ScopeID).Row().Scan(&state, &held, &available, &lines, &settles))
			require.Equal(t, tc.expected, state)
			require.Zero(t, settles)
			require.EqualValues(t, 100, held+available)
			if tc.calls == 0 {
				require.Zero(t, held)
			} else {
				require.Positive(t, held)
			}
			if state == "received" {
				require.EqualValues(t, 6, lines)
			} else {
				require.Zero(t, lines)
			}
			replay := sdkRequest(t.Context(), h, chatPath, key, body, f.token)
			if state == "unknown" {
				require.Equal(t, 409, replay.Code)
			} else {
				require.Equal(t, 200, replay.Code, replay.Body.String())
				require.NoError(t, f.db.Raw("SELECT available,held FROM ai.account WHERE scope_id=?", f.actor.ScopeID).Row().Scan(&available, &held))
				require.EqualValues(t, 98, available)
				require.Zero(t, held)
			}
			require.EqualValues(t, 1, tr.count.Load())
		})
	}
}

func TestTextReleaseRuntimePermissions(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	tr := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) { return textResult(r), nil }}
	// The owner prepares independently reviewed inputs. Only runtime privileges
	// are allowed for publication, preview, execution and financial settlement.
	err := f.db.Connection(func(conn *gorm.DB) error {
		conn = conn.Session(&gorm.Session{NewDB: true})
		if err := conn.Exec("SET ROLE glowloom_app").Error; err != nil {
			return err
		}
		defer func() { require.NoError(t, conn.Exec("RESET ROLE").Error) }()
		f.db = conn
		f.store = pg.New(conn, f.actor, f.auth)
		changed := f.cmd
		changed.PreviousID = f.release
		id, err := f.store.PublishTextRelease(ctx, changed)
		require.NoError(t, err)
		require.NotEqual(t, id, f.release)
		require.Error(t, conn.Exec("UPDATE ai.tariff_item SET rate=1 WHERE tariff_version_id=?", f.cmd.SaleVersionID).Error)
		require.Error(t, conn.Exec("INSERT INTO ai.route_verification SELECT * FROM ai.route_verification WHERE false").Error)
		h, key, body := f.router(tr), uuid.NewString(), f.body("runtime", false)
		for _, path := range []string{chatPath + "/quote", chatPath} {
			w := sdkRequest(ctx, h, path, key, body, f.token)
			require.Equal(t, 200, w.Code, w.Body.String())
		}
		return nil
	})
	require.NoError(t, err)
	require.EqualValues(t, 1, tr.count.Load())
}

// Reviews, tariffs and their effective channel are an atomic publication.
// A review ID from another logical model or one missing bucket must not
// create a new live pointer, even briefly.
func (f *releaseFixture) adminModel(t *testing.T) gwmodel.LogicalModel {
	t.Helper()
	models, err := f.catalog.ListLogicalModels(t.Context(), false)
	require.NoError(t, err)
	for _, m := range models {
		if m.ID == f.cmd.ModelID {
			return m
		}
	}
	t.Fatal("missing logical model")
	return gwmodel.LogicalModel{}
}

func TestTextReleaseAdminCatalog(t *testing.T) {
	f := newRelease(t)
	m := f.adminModel(t)
	require.True(t, m.Available)
	require.Nil(t, m.SalePrice)
	require.NotNil(t, m.PublishedChat)
	require.Len(t, m.Routes, 1)
	require.Equal(t, m.Routes[0].ID, m.PublishedChat.RouteID)
	require.Equal(t, gwmodel.TextRatesCNY{Input: "35", CachedInput: "17.5", Output: "140"}, m.PublishedChat.Sale)
	require.Equal(t, gwmodel.TextRatesCNY{Input: "17.5", CachedInput: "8.75", Output: "70"}, m.PublishedChat.Purchase)
	free := gwmodel.PricingFree
	for _, in := range []catalog.UpdateLogicalModelInput{
		{PricingMode: &free}, {SalePrice: &gwmodel.PriceSpec{}}, {Routes: []catalog.RoutePatchInput{{ID: m.Routes[0].ID}}},
	} {
		require.ErrorIs(t, f.catalog.UpdateLogicalModel(t.Context(), m.ID, in), gwmodel.ErrInvalid)
	}
	for _, enabled := range []bool{false, true} {
		require.NoError(t, f.catalog.UpdateLogicalModel(t.Context(), m.ID, catalog.UpdateLogicalModelInput{Enabled: &enabled}))
		item := f.adminModel(t)
		require.Equal(t, enabled, item.Available)
		require.Equal(t, enabled, item.PublishedChat != nil)
	}
}

func TestTextReleaseRejectsIncompletePublication(t *testing.T) {
	f, other := newRelease(t), newRelease(t)
	ctx := t.Context()
	cmd := f.cmd
	cmd.PreviousID = f.release
	cmd.PurchaseVersionID = other.cmd.PurchaseVersionID
	_, err := f.store.PublishTextRelease(ctx, cmd)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	cmd.PurchaseVersionID = f.cmd.PurchaseVersionID
	incomplete := uuid.New()
	require.NoError(t, f.db.Exec(`INSERT INTO ai.tariff_version
 SELECT ?,'sale',mode_spec_id,NULL,reference_id,2,valid_from,valid_until,currency,fx,multiplier,discount,approval_ref
 FROM ai.tariff_version WHERE id=?`, incomplete, cmd.SaleVersionID).Error)
	require.NoError(t, f.db.Exec(`INSERT INTO ai.tariff_item SELECT ?,metric,unit_quantity,rate
 FROM ai.tariff_item WHERE tariff_version_id=? AND metric<>'cached_input'`, incomplete, cmd.SaleVersionID).Error)
	cmd.SaleVersionID = incomplete
	_, err = f.store.PublishTextRelease(ctx, cmd)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	cmd.SaleVersionID = f.cmd.SaleVersionID
	require.NoError(t, f.db.Exec(`UPDATE ai.channel SET base_url='https://other.invalid/v1'
 WHERE id=(SELECT channel_id FROM ai.route_verification WHERE id=?)`, cmd.VerificationID).Error)
	_, err = f.store.PublishTextRelease(ctx, cmd)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	var current uuid.UUID
	var count int
	require.NoError(t, f.db.Raw(`SELECT m.current_release_id,count(*) FROM ai.logical_model m JOIN ai.model_release r ON r.model_id=m.id
 WHERE m.id=? GROUP BY m.id`, cmd.ModelID).Row().Scan(&current, &count))
	require.Equal(t, f.release, current)
	require.Equal(t, 1, count)
	// The catalog cannot be changed through the application's old pricing form.
	require.Error(t, f.db.Exec("UPDATE ai.tariff_version SET multiplier=3 WHERE id=?", cmd.SaleVersionID).Error)
}

func TestTextReleaseReferenceIsolation(t *testing.T) {
	ctx := t.Context()
	db := database(t)
	store := catalog.NewStore(db, nil)
	// Clocks past the public retirement date must see an empty listing.
	var active bool
	require.NoError(t, db.Raw("SELECT retire_at>clock_timestamp() FROM catalog.upstream_revision WHERE id='c7448f85-7e52-4673-a2e2-cf832c415405'").Row().Scan(&active))
	refs, err := store.ModelReferences(ctx, catalog.DiscoveryRequest{PresetID: "openai"}, []gwmodel.CatalogModel{{ID: "gpt-4o", Source: "live"}})
	require.NoError(t, err)
	found := false
	for _, m := range refs {
		require.Equal(t, "gpt-4o", m.ID)
		require.False(t, found)
		found = true
		require.NotNil(t, m.PriceReference)
		require.Equal(t, "USD", m.PriceReference.Currency)
		require.Equal(t, 1.25, m.PriceReference.CachedPerMillion)
		require.Equal(t, 128000, m.ContextWindow)
		require.Equal(t, 16384, m.MaxOutputTokens)
	}
	require.Equal(t, active, found)
	for _, req := range []catalog.DiscoveryRequest{{PresetID: "openrouter"}, {PresetID: "openai", BaseURL: "https://other.invalid/v1"}, {PresetID: "openai", Headers: map[string]string{"test": "no"}}} {
		models, err := store.ModelReferences(ctx, req, []gwmodel.CatalogModel{{ID: "gpt-4o", Source: "live"}})
		require.NoError(t, err)
		require.Len(t, models, 1)
		require.Nil(t, models[0].PriceReference)
	}
}

func TestTextReleaseAdminHTTP(t *testing.T) {
	f := newRelease(t)
	engine := gin.New()
	session := engine.Group("/api", func(c *gin.Context) { identityhttp.SetPrincipal(c, f.actor); c.Next() })
	gatewayhttp.New(f.db, f.auth, nil, nil).RegisterWalletAndBilling(session, session)
	publish := func(body string) *httptest.ResponseRecorder {
		return sdkRequest(t.Context(), engine, "admin/text-releases", "", body, "")
	}
	cmd := f.cmd
	cmd.PreviousID = f.release
	raw, err := json.Marshal(cmd)
	require.NoError(t, err)
	require.Equal(t, 400, publish(strings.TrimSuffix(string(raw), "}")+`,"rate":"0"}`).Code)
	require.Equal(t, 400, publish(string(raw)+`{}`).Code)
	w := publish(string(raw))
	require.Equal(t, 200, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "release_id")
	require.Equal(t, 409, publish(string(raw)).Code)
	require.NoError(t, f.db.Exec(`UPDATE identity."user" SET platform_epoch=platform_epoch+1 WHERE id=?`, f.actor.ID).Error)
	require.Equal(t, 403, publish(string(raw)).Code)
}

func TestOpenAIDirect(t *testing.T) {
	f := newReleaseAccount(t)
	ctx, db := t.Context(), f.db
	_, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{
		Name: f.name, PresetID: "openai", APIFormat: "openai", BaseURL: "https://api.openai.com/v1",
		APIKey: "isolated-text-fixture", QuotaGroup: uuid.NewString(), MaxConcurrency: 1, RPMLimit: 10,
		SelectedModels: []gwmodel.ChannelModelSelection{{LogicalCode: f.name, UpstreamModelID: "gpt-4o", Capability: "chat", Enabled: true, Protocol: "openai_chat"}},
	})
	require.NoError(t, err)
	f.cmd = pg.ModelPublication{VerificationID: uuid.New(), SaleVersionID: uuid.New(), PurchaseVersionID: uuid.New()}
	require.NoError(t, db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&f.cmd.ModelID))

	r := f.adminModel(t).ConfiguredRoutes[0]
	require.True(t, r.CanReviewText)
	key := []byte(uuid.NewString()[:32])
	in := pg.DirectReview{ModelID: f.cmd.ModelID, RouteID: r.ID, Multiplier: "1.5", Input: 10000, Cached: 2000, Output: 1000}
	_, err = f.store.PreviewDirect(ctx, in, key)
	require.ErrorIs(t, err, domain.ErrInvalid)
	in.FX = "7"
	preview, err := f.store.PreviewDirect(ctx, in, key)
	require.NoError(t, err)
	require.EqualValues(t, 262500, preview.Peak.PurchaseMicros)
	require.EqualValues(t, 393750, preview.Peak.SaleMicros)
	discover := func(context.Context, domain.Route) ([]string, error) { return []string{"gpt-4o"}, nil }
	bad := preview.Confirmation
	bad.Review.FX = "8"
	_, err = f.store.ConfirmDirect(ctx, bad, key, discover)
	require.ErrorIs(t, err, domain.ErrConflict)
	_, err = f.store.ConfirmDirect(ctx, preview.Confirmation, key, discover)
	require.NoError(t, err)
	require.True(t, f.adminModel(t).Available)
}

func TestContextDirect(t *testing.T) {
	for _, sku := range []string{"gpt-6-luna", "gpt-6.2-sol"} {
		t.Run(sku, func(t *testing.T) {
			f := newReleaseAccount(t)
			ctx, db := t.Context(), f.db
			_, err := f.catalog.SaveChannel(ctx, catalog.SaveChannelInput{
				Name: f.name, PresetID: "openai", APIFormat: "openai", BaseURL: "https://api.openai.com/v1",
				APIKey: "isolated-text-fixture", QuotaGroup: uuid.NewString(), MaxConcurrency: 1, RPMLimit: 10,
				SelectedModels: []gwmodel.ChannelModelSelection{{LogicalCode: f.name, UpstreamModelID: sku, Capability: "chat", Enabled: true, Protocol: "openai_chat"}},
			})
			require.NoError(t, err)
			f.cmd = pg.ModelPublication{VerificationID: uuid.New(), SaleVersionID: uuid.New(), PurchaseVersionID: uuid.New()}
			require.NoError(t, db.Raw("SELECT id FROM ai.logical_model WHERE code=?", f.name).Row().Scan(&f.cmd.ModelID))

			r := f.adminModel(t).ConfiguredRoutes[0]
			require.True(t, r.CanReviewText)
			key := []byte(uuid.NewString()[:32])

			in := pg.DirectReview{ModelID: f.cmd.ModelID, RouteID: r.ID, Multiplier: "1", FX: "7", Input: 270000, Cached: 1000, Write: 1000, Output: 1000}
			short, err := f.store.PreviewDirect(ctx, in, key)
			require.NoError(t, err)
			require.EqualValues(t, 272001, short.Peak.Sale.LongFrom)
			in.Input++
			preview, err := f.store.PreviewDirect(ctx, in, key)
			require.NoError(t, err)
			require.Greater(t, preview.Peak.SaleMicros, short.Peak.SaleMicros)
			discover := func(context.Context, domain.Route) ([]string, error) { return []string{sku}, nil }
			bad := preview.Confirmation
			bad.Review.FX = "8"
			_, err = f.store.ConfirmDirect(ctx, bad, key, discover)
			require.ErrorIs(t, err, domain.ErrConflict)
			release, err := f.store.ConfirmDirect(ctx, preview.Confirmation, key, discover)
			require.NoError(t, err)
			require.True(t, f.adminModel(t).Available)

			m, _, err := pg.PreviewRelease(ctx, f.db, release)
			require.NoError(t, err)
			u := domain.Usage{Input: 272001, CacheRead: 1000, CacheWrite: 1000, Output: 1000}
			amount, err := m.Price.Cost(u)
			require.NoError(t, err)
			require.Equal(t, preview.Peak.SaleMicros, amount)
			metrics, err := m.Price.TextMetrics(u)
			require.NoError(t, err)
			require.EqualValues(t, 270001, metrics["long.input"])
			require.EqualValues(t, 1000, metrics["long.cache_write"])
			verifyTextQuote(t, f, m)
		})
	}
}

func TestRoutingGroupSDK(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	tr := &testTextTransport{send: func(r *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
		require.Equal(t, f.release.String(), r.ModelReleaseID)
		return textResult(r), nil
	}}
	h := f.router(tr)
	g := pg.RoutingGroup{Code: "group/" + uuid.NewString(), Name: "编剧", Enabled: true, Strategy: "weighted", Members: []pg.RoutingTarget{{ModelID: f.cmd.ModelID, Weight: 100}}}
	_, err := f.store.SaveRoutingGroup(ctx, g, true)
	require.NoError(t, err)
	list, err := f.store.RoutingGroups(ctx)
	require.NoError(t, err)
	require.NotEmpty(t, list)
	body := strings.Replace(f.body("sdk", false), f.name, g.Code, 1)
	require.Contains(t, body, g.Code)
	key := uuid.NewString()
	quote := sdkRequest(ctx, h, chatPath+"/quote", key, body, f.token)
	require.Equal(t, 200, quote.Code, quote.Body.String())
	g.Pattern = f.name
	g.Members = nil
	g.Strategy = "capacity"
	_, err = f.store.SaveRoutingGroup(ctx, g, false)
	require.NoError(t, err)
	for _, k := range []string{key, uuid.NewString()} {
		r := sdkRequest(ctx, h, chatPath, k, body, f.token)
		require.Equal(t, 200, r.Code, r.Body.String())
	}
	g.Enabled = false
	_, err = f.store.SaveRoutingGroup(ctx, g, false)
	require.NoError(t, err)
	require.NotEqual(t, 200, sdkRequest(ctx, h, chatPath, uuid.NewString(), body, f.token).Code)
	require.Equal(t, 200, sdkRequest(ctx, h, chatPath, key, body, f.token).Code)
	require.EqualValues(t, 2, tr.count.Load())
}
