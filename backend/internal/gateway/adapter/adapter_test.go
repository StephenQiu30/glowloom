package adapter_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestOpenAICompatStreamSetsIncludeUsageAndGuardsParallelToolCalls(t *testing.T) {
	var seenBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &seenBody)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"id\":\"cmpl-1\",\"choices\":[{\"delta\":{\"content\":\"hello \"}}]}\n\n"))
		_, _ = w.Write([]byte("data: {\"id\":\"cmpl-1\",\"choices\":[{\"delta\":{\"content\":\"world\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":5,\"total_tokens\":15}}\n\n"))
		_, _ = w.Write([]byte("data: [DONE]\n\n"))
	}))
	defer srv.Close()

	fc := adapter.NewFencedClient(true)
	fc.OverrideTransport = srv.Client().Transport
	ta := adapter.NewTextAdapter(fc)

	parallelFalse := false
	target := model.ResolvedTarget{
		Model:         model.LogicalModel{Code: "openai/gpt-4o"},
		Route:         model.LogicalModelRoute{Protocol: model.ProtocolOpenAIChat},
		Secret:        model.CredentialSecret{APIKey: "sk-test"},
		UpstreamModel: "gpt-4o",
		BaseURL:       srv.URL + "/v1",
		AllowPrivate:  true,
	}
	var streamed strings.Builder
	resp, err := ta.StreamChat(context.Background(), target, model.CanonicalChatRequest{
		Model:             "openai/gpt-4o",
		Messages:          []model.CanonicalMessage{{Role: "user", Content: json.RawMessage(`"hi"`)}},
		Stream:            true,
		ParallelToolCalls: &parallelFalse, // No tools passed -> must NOT be injected!
	}, func(ch model.CanonicalStreamChunk) error {
		streamed.WriteString(ch.TextDelta)
		return nil
	})
	if err != nil {
		t.Fatalf("stream chat: %v", err)
	}
	if streamed.String() != "hello world" {
		t.Fatalf("expected streamed 'hello world', got %q", streamed.String())
	}
	if resp.Usage.InputTokens != 10 || resp.Usage.OutputTokens != 5 || resp.Usage.Source != "provider_usage" {
		t.Fatalf("unexpected usage: %+v", resp.Usage)
	}
	so, ok := seenBody["stream_options"].(map[string]any)
	if !ok || so["include_usage"] != true {
		t.Fatalf("expected stream_options.include_usage=true, got %+v", seenBody["stream_options"])
	}
	if _, injected := seenBody["parallel_tool_calls"]; injected {
		t.Fatalf("parallel_tool_calls must NOT be injected when no tools are provided")
	}
}

func TestGeminiNeverReceivesParallelToolCalls(t *testing.T) {
	var seenBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &seenBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"ok from gemini"}]}}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":3,"totalTokenCount":7}}`))
	}))
	defer srv.Close()

	fc := adapter.NewFencedClient(true)
	fc.OverrideTransport = srv.Client().Transport
	ta := adapter.NewTextAdapter(fc)

	parallelFalse := false
	resp, err := ta.Chat(context.Background(), model.ResolvedTarget{
		Model:         model.LogicalModel{Code: "google/gemini-2.5-pro"},
		Route:         model.LogicalModelRoute{Protocol: model.ProtocolGemini},
		Secret:        model.CredentialSecret{APIKey: "gm-key"},
		UpstreamModel: "gemini-2.5-pro",
		BaseURL:       srv.URL,
		AllowPrivate:  true,
	}, model.CanonicalChatRequest{
		Model:             "google/gemini-2.5-pro",
		Messages:          []model.CanonicalMessage{{Role: "user", Content: json.RawMessage(`"hi"`)}},
		ParallelToolCalls: &parallelFalse,
	})
	if err != nil {
		t.Fatalf("gemini chat: %v", err)
	}
	if resp.Content != "ok from gemini" || resp.Usage.TotalTokens != 7 {
		t.Fatalf("unexpected gemini resp: %+v", resp)
	}
	if _, injected := seenBody["parallel_tool_calls"]; injected {
		t.Fatalf("Gemini payload must never contain parallel_tool_calls")
	}
}

func TestMediaAdapterVercelHeadersAndBytePlusGETPoll(t *testing.T) {
	var seenMethod, seenPath string
	var seenHeaders http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethod = r.Method
		seenPath = r.URL.Path
		seenHeaders = r.Header.Clone()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"task-1","status":"succeeded"}`))
	}))
	defer srv.Close()

	fc := adapter.NewFencedClient(true)
	fc.OverrideTransport = srv.Client().Transport
	ma := adapter.NewMediaAdapter(fc)

	// 1. Vercel image must include all 4 required ai-gateway-* headers.
	_, err := ma.Dispatch(context.Background(), model.ResolvedTarget{
		Route:         model.LogicalModelRoute{Protocol: model.ProtocolVercelImage},
		Secret:        model.CredentialSecret{APIKey: "vc-key"},
		UpstreamModel: "google/imagen-4.0-generate-001",
		BaseURL:       srv.URL + "/v1",
		AllowPrivate:  true,
	}, model.MediaRequest{Payload: json.RawMessage(`{"prompt":"sunset"}`)})
	if err != nil {
		t.Fatalf("vercel image: %v", err)
	}
	if seenHeaders.Get("ai-gateway-protocol-version") != "0.0.1" || seenHeaders.Get("ai-model-id") != "google/imagen-4.0-generate-001" {
		t.Fatalf("missing vercel headers: %+v", seenHeaders)
	}

	// 2. BytePlus video poll must use HTTP GET.
	_, err = ma.Dispatch(context.Background(), model.ResolvedTarget{
		Route:         model.LogicalModelRoute{Protocol: model.ProtocolBytePlusVideo},
		Secret:        model.CredentialSecret{APIKey: "bp-key"},
		UpstreamModel: "seedance-1-0-pro-250528",
		BaseURL:       srv.URL + "/api/v3",
		AllowPrivate:  true,
	}, model.MediaRequest{TaskID: "task-999"})
	if err != nil {
		t.Fatalf("byteplus poll: %v", err)
	}
	if seenMethod != http.MethodGet || seenPath != "/api/v3/contents/generations/tasks/task-999" {
		t.Fatalf("expected GET /api/v3/contents/generations/tasks/task-999, got %s %s", seenMethod, seenPath)
	}
}
