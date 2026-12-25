package aigateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type stubKeys struct {
	apiKey string
}

func (k stubKeys) Open(string, uuid.UUID, uuid.UUID, []byte) ([]byte, error) {
	return json.Marshal(map[string]string{"api_key": k.apiKey})
}

type stubFallbackProvider struct {
	called bool
}

func (f *stubFallbackProvider) Send(context.Context, application.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
	f.called = true
	return domain.Receipt{Body: json.RawMessage(`{"fallback":true}`)}, nil
}

type stubAgentGatewayTransport struct {
	unaryResp    *agentpb.GatewayTextResponse
	unaryErr     error
	streamFrames []*agentpb.GatewayStreamFrame
	streamErr    error
	lastReq      *agentpb.GatewayTextRequest
}

func (s *stubAgentGatewayTransport) GenerateText(_ context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
	s.lastReq = req
	if s.unaryErr != nil {
		return nil, s.unaryErr
	}
	return s.unaryResp, nil
}

func (s *stubAgentGatewayTransport) StreamText(_ context.Context, req *agentpb.GatewayTextRequest, onFrame func(*agentpb.GatewayStreamFrame) error) error {
	s.lastReq = req
	for _, f := range s.streamFrames {
		if err := onFrame(f); err != nil {
			return err
		}
	}
	return s.streamErr
}

func testPrice() domain.Price {
	return domain.Price{
		Input:      1000000,
		Output:     2000000,
		Currency:   "CNY",
		FX:         "1",
		Multiplier: "1",
		Discount:   "1",
	}
}

func testDispatch(protocol, baseURL string, raw json.RawMessage, stream bool) application.Dispatch {
	modelID := uuid.New()
	return application.Dispatch{
		Attempt: uuid.New(),
		Call: domain.Call{
			ID:       uuid.New(),
			Scope:    uuid.New(),
			Actor:    uuid.New(),
			Key:      "idem-1",
			Stream:   stream,
			Deadline: time.Now().Add(60 * time.Second),
			Model: domain.Model{
				ID:        modelID,
				Name:      "gpt-4o",
				Protocol:  protocol,
				Price:     testPrice(),
				MaxInput:  8192,
				MaxOutput: 2048,
				Tools:     true,
				Stream:    true,
			},
			Raw: raw,
		},
		Route: domain.Route{
			ID:            uuid.New(),
			ModelID:       modelID,
			Supplier:      uuid.New(),
			Credential:    uuid.New(),
			Group:         "default",
			BaseURL:       baseURL,
			UpstreamModel: "gpt-4o-2025",
			Protocol:      protocol,
			Purchase:      testPrice(),
			KeyID:         "k1",
			Ciphertext:    []byte("sealed"),
			Priority:      1,
		},
	}
}

func TestAgentGatewayProviderTextCutoverAndFallback(t *testing.T) {
	t.Run("delegates chat unary with tool call and pre-resolved candidate", func(t *testing.T) {
		transport := &stubAgentGatewayTransport{
			unaryResp: &agentpb.GatewayTextResponse{
				ProviderRequestId: "up-chat-1",
				Text:              "Let me check.",
				FinishReason:      "tool-calls",
				ToolCalls: []*agentpb.GatewayToolCall{{
					ToolCallId: "tc_1",
					ToolName:   "get_scene",
					InputJson:  []byte(`{"scene_id":"s1"}`),
				}},
				Usage: &agentpb.GatewayNormalizedUsage{
					InputTokens:  1000,
					OutputTokens: 500,
					TotalTokens:  1500,
					Source:       "provider_usage",
				},
			},
		}
		fallback := &stubFallbackProvider{}
		p := aigateway.NewAgentGatewayProvider(transport, stubKeys{apiKey: "sk-live-1"}, fallback)

		raw := json.RawMessage(`{"model":"gpt-4o","max_tokens":512,"seed":0,"frequency_penalty":0.2,"top_p":0.6,"parallel_tool_calls":false,"stop":"END","tool_choice":{"type":"function","function":{"name":"get_scene"}},"messages":[{"role":"system","content":"be brief"},{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"get_scene","description":"read scene","parameters":{"type":"object"}}}]}`)
		d := testDispatch("chat", "https://api.openai.com/v1", raw, false)

		receipt, err := p.Send(t.Context(), d, nil)
		require.NoError(t, err)
		require.False(t, fallback.called)
		require.Equal(t, "up-chat-1", receipt.UpstreamID)
		require.Equal(t, int64(1000), receipt.Usage.Input)
		require.Equal(t, int64(500), receipt.Usage.Output)
		require.Greater(t, receipt.PurchaseMicros, int64(0))
		require.Equal(t, "be brief", transport.lastReq.GetSystemPrompt())
		require.Equal(t, 0.6, transport.lastReq.GetTopP())
		require.NotNil(t, transport.lastReq.Seed)
		require.NotNil(t, transport.lastReq.ParallelToolCalls)
		require.Equal(t, []string{"END"}, transport.lastReq.StopSequences)
		require.Equal(t, "get_scene", transport.lastReq.GetToolName())
		require.Len(t, transport.lastReq.GetCandidates(), 1)
		require.Equal(t, "openai-chat", transport.lastReq.GetCandidates()[0].GetProtocol())
		require.Equal(t, "sk-live-1", transport.lastReq.GetCandidates()[0].GetApiKey())

		var parsed map[string]any
		require.NoError(t, json.Unmarshal(receipt.Body, &parsed))
		require.Equal(t, "chat.completion", parsed["object"])
		require.Equal(t, "gpt-4o-2025", parsed["model"])
	})

	t.Run("delegates chat streaming and emits native SSE chunks plus [DONE]", func(t *testing.T) {
		transport := &stubAgentGatewayTransport{
			streamFrames: []*agentpb.GatewayStreamFrame{
				{FrameType: "text_delta", TextDelta: "Hello "},
				{FrameType: "text_delta", TextDelta: "Glowloom"},
				{
					FrameType:         "finish",
					FinishReason:      "stop",
					ProviderRequestId: "up-stream-1",
					Usage: &agentpb.GatewayNormalizedUsage{
						InputTokens:  200,
						OutputTokens: 100,
						TotalTokens:  300,
						Source:       "provider_usage",
					},
				},
			},
		}
		p := aigateway.NewAgentGatewayProvider(transport, stubKeys{apiKey: "sk-live-2"}, &stubFallbackProvider{})
		raw := json.RawMessage(`{"model":"gpt-4o","max_tokens":256,"stream":true,"messages":[{"role":"user","content":"hello"}]}`)
		d := testDispatch("chat", "https://openrouter.ai/api/v1", raw, true)

		var emitted []provider.Event
		receipt, err := p.Send(t.Context(), d, func(frame json.RawMessage) error {
			var ev provider.Event
			require.NoError(t, json.Unmarshal(frame, &ev))
			emitted = append(emitted, ev)
			return nil
		})
		require.NoError(t, err)
		require.Equal(t, "openai-compatible", transport.lastReq.GetCandidates()[0].GetProtocol())
		require.Equal(t, "up-stream-1", receipt.UpstreamID)
		require.Len(t, emitted, 4) // 2 text deltas + final chunk + [DONE]
		require.Equal(t, "[DONE]", emitted[len(emitted)-1].Data)
		require.Contains(t, string(receipt.Body), "Hello Glowloom")
	})

	t.Run("rejects missing usage as ErrUnknown without guessing", func(t *testing.T) {
		transport := &stubAgentGatewayTransport{
			unaryResp: &agentpb.GatewayTextResponse{
				Text: "no usage",
				Usage: &agentpb.GatewayNormalizedUsage{
					Source: "missing",
				},
			},
		}
		p := aigateway.NewAgentGatewayProvider(transport, stubKeys{apiKey: "sk-live-3"}, &stubFallbackProvider{})
		raw := json.RawMessage(`{"model":"gpt-4o","max_tokens":128,"messages":[{"role":"user","content":"hi"}]}`)
		_, err := p.Send(t.Context(), testDispatch("chat", "https://api.openai.com/v1", raw, false), nil)
		require.True(t, errors.Is(err, domain.ErrUnknown))
	})

	t.Run("delegates embeddings to Agent with pinned dimensions and instruction", func(t *testing.T) {
		fallback := &stubFallbackProvider{}
		transport := &stubAgentGatewayTransport{}
		p := aigateway.NewAgentGatewayProvider(transport, stubKeys{apiKey: "sk-live"}, fallback)

		dMedia := testDispatch("media", "https://ark.cn-beijing.volces.com/api/v3", json.RawMessage(`{}`), false)
		_, err := p.Send(t.Context(), dMedia, nil)
		require.NoError(t, err)
		require.True(t, fallback.called)

		fallback.called = false
		dEmbed := testDispatch(domain.EmbeddingProtocol, domain.EmbeddingBaseURL, json.RawMessage(`{"purpose":"document","text":"test"}`), false)
		dEmbed.Route.UpstreamModel = domain.EmbeddingModel
		result, err := p.Send(t.Context(), dEmbed, nil)
		require.NoError(t, err)
		require.Equal(t, "vec", result.UpstreamID)
		require.False(t, fallback.called)
	})
}

func (s *stubAgentGatewayTransport) GenerateEmbedding(_ context.Context, req *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error) {
	if req.GetEmbeddingDimensions() != domain.EmbeddingDimensions || req.GetEmbeddingInstruction() == "" || req.GetMaxInputTokens() != 8192 {
		return nil, errors.New("invalid contract")
	}
	vector := make([]float64, domain.EmbeddingDimensions)
	vector[0] = 1
	return &agentpb.GatewayEmbeddingResponse{ProviderRequestId: "vec", Embeddings: []*agentpb.GatewayEmbeddingVector{{Values: vector}}, Usage: &agentpb.GatewayNormalizedUsage{Source: "provider_usage", InputTokens: 2, TotalTokens: 2}}, nil
}

func (s *stubAgentGatewayTransport) SelectChannel(_ context.Context, in *agentpb.GatewaySelectionRequest) (*agentpb.GatewaySelectionResponse, error) {
	for _, item := range in.Candidates {
		if item.ApiKey != "" {
			return nil, errors.New("unexpected secret")
		}
	}
	return &agentpb.GatewaySelectionResponse{ChannelId: in.Candidates[len(in.Candidates)-1].ChannelId}, nil
}
func TestGatewaySelectionUsesAgentDecision(t *testing.T) {
	p := aigateway.NewAgentGatewayProvider(&stubAgentGatewayTransport{}, nil, nil)
	routes := []domain.Route{{ID: uuid.New()}, {ID: uuid.New()}}
	id, err := p.SelectChannel(t.Context(), routes)
	require.NoError(t, err)
	require.Equal(t, routes[1].ID, id)
}
