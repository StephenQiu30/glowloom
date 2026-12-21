package adapter_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestEmbeddingUsesOnlyTheVectorProtocol(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/embeddings" || r.Header.Get("Authorization") != "Bearer isolated" {
			t.Error("unexpected embedding endpoint")
		}
		_, _ = io.WriteString(w, `{"data":[{"index":0,"embedding":[0.3,0.5]}],"usage":{"prompt_tokens":5,"total_tokens":5}}`)
	}))
	defer server.Close()
	client := adapter.NewFencedClient(true)
	client.OverrideTransport = server.Client().Transport
	result, err := adapter.NewEmbeddingAdapter(client).Embed(t.Context(), model.ResolvedTarget{
		Model: model.LogicalModel{Code: "test-vector"}, Secret: model.CredentialSecret{APIKey: "isolated"},
		BaseURL: server.URL + "/v1", UpstreamModel: "vectors", AllowPrivate: true, Route: model.LogicalModelRoute{Protocol: model.ProtocolOpenAIEmbedding},
	}, model.CanonicalEmbeddingRequest{Inputs: []string{"query"}})
	if err != nil || result.Usage.InputTokens != 5 || len(result.Embeddings) != 1 || len(result.Embeddings[0]) != 2 {
		t.Fatalf("embedding response %+v, %v", result, err)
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
