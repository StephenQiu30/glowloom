package runtimeclient_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

func TestDirectCreationExclusionsAreAlwaysAnArray(t *testing.T) {
	operationID := uuid.NewString()
	for _, tc := range []struct {
		name    string
		action  agentpb.DirectCreationAction
		exclude []string
		want    []string
	}{
		{"quote", agentpb.DirectCreationQuote, nil, []string{}},
		{"confirm", agentpb.DirectCreationConfirm, nil, []string{}},
		{"batch quote", agentpb.DirectCreationBatchQuote, nil, []string{}},
		{"batch confirm", agentpb.DirectCreationBatchConfirm, []string{operationID}, []string{operationID}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body struct {
					Excluded []string `json:"excluded_operation_ids"`
				}
				if r.Method != http.MethodPost || r.URL.Path != "/internal/agent/direct-creations" {
					http.NotFound(w, r)
					return
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Excluded == nil {
					w.WriteHeader(http.StatusUnprocessableEntity)
					_, _ = io.WriteString(w, `{"status_code":422,"problem_code":"invalid_request"}`)
					return
				}
				if !slices.Equal(body.Excluded, tc.want) {
					t.Errorf("got exclusions %v, want %v", body.Excluded, tc.want)
				}
				_, _ = io.WriteString(w, `{"status_code":200}`)
			}))
			defer srv.Close()
			client, err := runtimeclient.New(srv.URL, strings.Repeat("k", 40))
			require.NoError(t, err)
			result, err := client.AdmitDirectCreation(t.Context(), &agentpb.DirectCreationRequest{
				Action: tc.action, IdempotencyKey: uuid.NewString(), ExcludedOperationIDs: tc.exclude,
			})
			require.NoError(t, err)
			require.Equal(t, int32(http.StatusOK), result.StatusCode)
		})
	}
}

func TestHTTPAndSSERuntimeAndGatewayClient(t *testing.T) {
	token := strings.Repeat("k", 40)
	gatewayKey := strings.Repeat("g", 40)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key, audience := token, "agent"
		if strings.HasPrefix(r.URL.Path, "/internal/gateway/") {
			key, audience = gatewayKey, "ai-gateway"
		}
		if r.Header.Get("Authorization") != "Bearer "+key {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Header.Get("X-Agent-Audience") != audience {
			w.WriteHeader(http.StatusForbidden)
			return
		}

		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/internal/agent/skills":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"skills": []map[string]any{
					{
						"name":        "storyboard",
						"title":       "Storyboard",
						"description": "Storyboard skill",
						"digest":      strings.Repeat("a", 64),
						"version":     "1.0.0",
						"source_kind": "builtin",
					},
				},
			})

		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/inputs"):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"run_id":     "run-1",
				"request_id": "req-1",
				"attempt":    "att-1",
				"sequence":   1,
			})

		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/events"):
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			_, _ = io.WriteString(w, "id: 2\nevent: run.completed\ndata: {\"status\":\"completed\"}\n\n")

		case r.Method == http.MethodPost && r.URL.Path == "/internal/gateway/text":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"dispatch_id":         "d-1",
				"attempt_id":          "a-1",
				"provider_request_id": "req-up-1",
				"text":                "hello from fastify",
				"reasoning":           "",
				"tool_calls":          []any{},
				"finish_reason":       "stop",
				"settlement_status":   "settled",
				"usage": map[string]any{
					"input_tokens":  10,
					"output_tokens": 5,
					"total_tokens":  15,
					"source":        "provider_usage",
				},
			})

		case r.Method == http.MethodPost && r.URL.Path == "/internal/gateway/text/stream":
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			_, _ = io.WriteString(w, "event: text_delta\ndata: {\"dispatch_id\":\"d-2\",\"attempt_id\":\"a-2\",\"frame_type\":\"text_delta\",\"text_delta\":\"hi \"}\n\n")
			_, _ = io.WriteString(w, "event: finish\ndata: {\"dispatch_id\":\"d-2\",\"attempt_id\":\"a-2\",\"frame_type\":\"finish\",\"finish_reason\":\"stop\",\"provider_request_id\":\"up-2\"}\n\n")

		case r.Method == http.MethodPost && r.URL.Path == "/internal/gateway/video/estimate-tokens":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"tokens": 4096})

		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	ctx := context.Background()

	// 1. RuntimeClient over HTTP + SSE
	rt, err := runtimeclient.New(srv.URL, token)
	if err != nil {
		t.Fatalf("runtimeclient.New: %v", err)
	}
	skills, err := rt.ListBuiltinSkills(ctx, uuid.Nil)
	if err != nil || len(skills) != 1 || skills[0].BuiltinName != "storyboard" {
		t.Fatalf("ListBuiltinSkills = %v, %v", skills, err)
	}

	sseResp, err := rt.Request(ctx, "subscribeAgentEvents", map[string]string{"rid": "run-1"}, url.Values{
		"actor_id":   {"a"},
		"project_id": {"p"},
	}, nil, "1")
	if err != nil {
		t.Fatalf("subscribeAgentEvents: %v", err)
	}
	sseBytes, _ := io.ReadAll(sseResp.Body)
	_ = sseResp.Body.Close()
	if !strings.Contains(string(sseBytes), "event: run.completed") {
		t.Fatalf("unexpected SSE body: %s", string(sseBytes))
	}

	// 2. GatewayClient over HTTP + SSE
	gw, err := runtimeclient.NewGatewayClient(srv.URL, gatewayKey)
	if err != nil {
		t.Fatalf("NewGatewayClient: %v", err)
	}
	textResp, err := gw.GenerateText(ctx, &agentpb.GatewayTextRequest{
		ModelKey:     "claude-sonnet-4",
		MessagesJSON: []byte(`[{"role":"user","content":"hi"}]`),
	})
	if err != nil || textResp.GetText() != "hello from fastify" {
		t.Fatalf("GenerateText = %v, %v", textResp, err)
	}

	var streamed strings.Builder
	var finishReason string
	err = gw.StreamText(ctx, &agentpb.GatewayTextRequest{
		ModelKey:     "claude-sonnet-4",
		MessagesJSON: []byte(`[{"role":"user","content":"hi"}]`),
	}, func(frame *agentpb.GatewayStreamFrame) error {
		streamed.WriteString(frame.GetTextDelta())
		if frame.GetFinishReason() != "" {
			finishReason = frame.GetFinishReason()
		}
		return nil
	})
	if err != nil || streamed.String() != "hi " || finishReason != "stop" {
		t.Fatalf("StreamText = (%q, %q), err=%v", streamed.String(), finishReason, err)
	}

	// 3. Video token meter over HTTP
	meter, err := runtimeclient.NewVideoTokenMeter(srv.URL, gatewayKey)
	if err != nil {
		t.Fatalf("NewVideoTokenMeter: %v", err)
	}
	tokens, err := meter(ctx, gwdomain.VideoTokenTerms{Seconds: 5})
	if err != nil || tokens != 4096 {
		t.Fatalf("estimateVideoTokens = %d, %v", tokens, err)
	}
}

func gatewayHTTPFixture(t *testing.T, handle http.HandlerFunc) *runtimeclient.GatewayClient {
	t.Helper()
	srv := httptest.NewServer(handle)
	t.Cleanup(srv.Close)
	client, err := runtimeclient.NewGatewayClient(srv.URL, strings.Repeat("h", 32))
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, client.Close()) })
	return client
}

// Only a proven failure before dispatch permits a retry without reconciliation.
func TestGatewayClientErrorClassification(t *testing.T) {
	req := &agentpb.GatewayTextRequest{ModelKey: "fixture", MessagesJSON: []byte("[]")}
	for _, tc := range []struct {
		status int
		code   string
		want   error
	}{
		{503, "provider_pre_send_failed", application.ErrNotSent},
		{503, "connection refused", gwdomain.ErrUnknown},
		{503, "connect: timeout", gwdomain.ErrUnknown},
		{503, "shutting_down", gwdomain.ErrUnknown},
		{503, "upstream said provider_pre_send_failed", gwdomain.ErrUnknown},
		{500, "provider_pre_send_failed", gwdomain.ErrUnknown},
		{400, "bad_input", gwdomain.ErrInvalid},
	} {
		t.Run(tc.code+strconv.Itoa(tc.status), func(t *testing.T) {
			client := gatewayHTTPFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_ = json.NewEncoder(w).Encode(map[string]string{"error": tc.code})
			})
			_, err := client.GenerateText(t.Context(), req)
			require.ErrorIs(t, err, tc.want)
		})
	}
	const failed = `{"frame_type":"error","error_code":"provider_pre_send_failed"}`
	for _, tc := range []struct {
		name   string
		frames []string
		want   error
	}{
		{"before send", []string{failed}, application.ErrNotSent},
		{"authentication", []string{`{"frame_type":"error","error_code":"provider_auth_failed"}`}, gwdomain.ErrUnknown},
		{"accepted", []string{`{"frame_type":"error","error_code":"provider_pre_send_failed","provider_request_id":"accepted"}`}, gwdomain.ErrUnknown},
		{"after finish", []string{`{"frame_type":"finish"}`, failed}, gwdomain.ErrUnknown},
		{"after delta", []string{`{"frame_type":"text_delta","text_delta":"partial"}`, failed}, gwdomain.ErrUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := gatewayHTTPFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				for _, frame := range tc.frames {
					_, _ = io.WriteString(w, "data: "+frame+"\n\n")
				}
			})
			require.ErrorIs(t, client.StreamText(t.Context(), req, nil), tc.want)
		})
	}
}

func TestGatewayMediaChunksAndAmbiguousFailure(t *testing.T) {
	const size = 9 << 20
	for _, truncated := range []bool{false, true} {
		t.Run("truncated="+strconv.FormatBool(truncated), func(t *testing.T) {
			client := gatewayHTTPFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if _, err := io.Copy(io.Discard, r.Body); err != nil {
					t.Error(err)
					return
				}
				w.Header().Set("X-Provider-Request-Id", "req_fixture")
				w.Header().Set("Content-Length", strconv.Itoa(size))
				chunk := make([]byte, 1<<20)
				for sent := 0; sent < size; sent += len(chunk) {
					if _, err := w.Write(chunk); err != nil {
						t.Error(err)
						return
					}
					if truncated {
						return
					}
				}
			})
			reply, err := client.GenerateMedia(t.Context(), &agentpb.GatewayMediaRequest{Adapter: "openai", APIKey: "fixture", Payload: make([]byte, size)})
			if truncated {
				require.ErrorIs(t, err, gwdomain.ErrUnknown)
				require.Nil(t, reply)
				return
			}
			require.NoError(t, err)
			require.Len(t, reply.Data, size)
			require.Equal(t, "req_fixture", reply.RequestID)
		})
	}
}

func TestConversationAnswerWireFormat(t *testing.T) {
	sid, rid := uuid.NewString(), uuid.NewString()
	query := url.Values{"actor_id": {uuid.NewString()}, "org_id": {uuid.NewString()}, "scope_id": {uuid.NewString()}, "project_id": {uuid.NewString()}}
	bodies := make(chan map[string]any, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/agent/sessions/"+sid+"/runs/"+rid+"/interaction" || r.Method != http.MethodPost {
			w.WriteHeader(404)
			return
		}
		var raw map[string]any
		if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
			w.WriteHeader(400)
			return
		}
		bodies <- raw
		_, _ = io.WriteString(w, "{}")
	}))
	defer srv.Close()
	rt, err := runtimeclient.New(srv.URL, strings.Repeat("t", 40))
	require.NoError(t, err)
	for _, answer := range []runtimeclient.InteractionAnswer{
		{InteractionID: uuid.New(), DecisionID: uuid.New(), Action: "provide_input", Answer: "改为竖屏"},
		{InteractionID: uuid.New(), DecisionID: uuid.New(), Action: "edit", OmitStepIDs: []string{"S2"}},
	} {
		response, err := rt.Request(t.Context(), "respondRunInteraction", map[string]string{"sid": sid, "rid": rid}, query, answer, "")
		require.NoError(t, err)
		require.NoError(t, response.Body.Close())
		require.Equal(t, 200, response.StatusCode)
		raw := <-bodies
		require.Equal(t, answer.InteractionID.String(), raw["interaction_id"])
		require.Equal(t, answer.DecisionID.String(), raw["decision_id"])
		for key := range query {
			require.Equal(t, query.Get(key), raw[key])
		}
		if answer.Action == "edit" {
			require.Equal(t, []any{"S2"}, raw["omit_step_ids"])
		} else {
			require.NotContains(t, raw, "omit_step_ids", "the runtime rejects JSON null for an optional list")
			require.Equal(t, "改为竖屏", raw["answer"])
		}
	}
}
