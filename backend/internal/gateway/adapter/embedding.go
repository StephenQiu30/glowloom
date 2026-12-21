package adapter

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// EmbeddingAdapter only handles the two existing embedding protocols.
type EmbeddingAdapter struct {
	Client *FencedClient
}

// NewEmbeddingAdapter creates the embedding-only transport.
func NewEmbeddingAdapter(client *FencedClient) *EmbeddingAdapter {
	if client == nil {
		client = NewFencedClient(false)
	}
	return &EmbeddingAdapter{Client: client}
}

// Embed executes OpenAI-compatible or Volcengine Ark multimodal embeddings.
func (a *EmbeddingAdapter) Embed(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
	if target.Route.Protocol == model.ProtocolArkEmbedding {
		return a.embedArk(ctx, target, req)
	}
	return a.embedOpenAI(ctx, target, req)
}

func (a *EmbeddingAdapter) embedOpenAI(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
	payload := map[string]any{
		"model": target.UpstreamModel,
		"input": req.Inputs,
	}
	if req.Dimensions != nil && *req.Dimensions > 0 {
		payload["dimensions"] = *req.Dimensions
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	endpoint := strings.TrimRight(target.BaseURL, "/") + "/embeddings"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalEmbeddingResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}
	var parsed struct {
		Data []struct {
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
		Usage *struct {
			PromptTokens int64 `json:"prompt_tokens"`
			TotalTokens  int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	vecs := make([][]float64, 0, len(parsed.Data))
	for _, d := range parsed.Data {
		vecs = append(vecs, d.Embedding)
	}
	u := model.Usage{Source: "missing"}
	if parsed.Usage != nil {
		u = model.Usage{InputTokens: parsed.Usage.PromptTokens, TotalTokens: parsed.Usage.TotalTokens, Source: "provider_usage"}
		if u.TotalTokens == 0 {
			u.TotalTokens = u.InputTokens
		}
	}
	return model.CanonicalEmbeddingResponse{
		Model:             target.Model.Code,
		Embeddings:        vecs,
		Usage:             u,
		ProviderRequestID: resp.Header.Get("x-request-id"),
	}, nil
}

func (a *EmbeddingAdapter) embedArk(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
	if len(req.Inputs) != 1 {
		return model.CanonicalEmbeddingResponse{}, fmt.Errorf("%w: ark multimodal embedding expects 1 input per call", model.ErrInvalid)
	}
	payload := map[string]any{
		"model": target.UpstreamModel,
		"input": []map[string]any{{"type": "text", "text": req.Inputs[0]}},
	}
	if req.Dimensions != nil && *req.Dimensions > 0 {
		payload["dimensions"] = *req.Dimensions
	}
	if req.Instruction != "" {
		payload["instructions"] = req.Instruction
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	endpoint := strings.TrimRight(target.BaseURL, "/") + "/embeddings/multimodal"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalEmbeddingResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}
	var parsed struct {
		ID   string `json:"id"`
		Data struct {
			Embedding []float64 `json:"embedding"`
		} `json:"data"`
		Usage *struct {
			PromptTokens int64 `json:"prompt_tokens"`
			TotalTokens  int64 `json:"total_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalEmbeddingResponse{}, err
	}
	if !hasPositiveNorm(parsed.Data.Embedding) {
		return model.CanonicalEmbeddingResponse{}, fmt.Errorf("ark returned empty or zero-norm embedding vector")
	}
	u := model.Usage{Source: "missing"}
	if parsed.Usage != nil {
		u = model.Usage{InputTokens: parsed.Usage.PromptTokens, TotalTokens: parsed.Usage.TotalTokens, Source: "provider_usage"}
		if u.TotalTokens == 0 {
			u.TotalTokens = u.InputTokens
		}
	}
	return model.CanonicalEmbeddingResponse{
		Model:             target.Model.Code,
		Embeddings:        [][]float64{parsed.Data.Embedding},
		Usage:             u,
		ProviderRequestID: firstNonEmpty(resp.Header.Get("x-request-id"), parsed.ID),
	}, nil
}

func hasPositiveNorm(vec []float64) bool {
	if len(vec) == 0 {
		return false
	}
	var sum float64
	for _, v := range vec {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return false
		}
		sum += v * v
	}
	return sum > 0
}
