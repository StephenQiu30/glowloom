package runtimeclient_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

func TestHTTPAndSSERuntimeAndGatewayClient(t *testing.T) {
	token := strings.Repeat("k", 40)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Header.Get("X-Agent-Audience") != "agent" {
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
	gw, err := runtimeclient.NewGatewayClient(srv.URL, token)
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
	meter, err := runtimeclient.NewVideoTokenMeter(srv.URL, token)
	if err != nil {
		t.Fatalf("NewVideoTokenMeter: %v", err)
	}
	tokens, err := meter(ctx, gwdomain.VideoTokenTerms{Seconds: 5})
	if err != nil || tokens != 4096 {
		t.Fatalf("estimateVideoTokens = %d, %v", tokens, err)
	}
}
