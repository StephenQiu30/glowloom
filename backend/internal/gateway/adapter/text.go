package adapter

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// TextAdapter executes unary and streaming chat + embeddings across OpenAI Chat,
// OpenAI Responses, Anthropic Messages, Google Gemini, and Volcengine Ark Embedding.
type TextAdapter struct {
	Client *FencedClient
}

// NewTextAdapter creates a unified cross-protocol TextAdapter.
func NewTextAdapter(client *FencedClient) *TextAdapter {
	if client == nil {
		client = NewFencedClient(false)
	}
	return &TextAdapter{Client: client}
}

// Chat executes a unary cross-protocol chat completion against target.
func (a *TextAdapter) Chat(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest) (model.CanonicalChatResponse, error) {
	req.Stream = false
	switch target.Route.Protocol {
	case model.ProtocolAnthropic:
		return a.chatAnthropic(ctx, target, req)
	case model.ProtocolGemini:
		return a.chatGemini(ctx, target, req)
	case model.ProtocolOpenAIResponses:
		return a.chatOpenAIResponses(ctx, target, req)
	default:
		return a.chatOpenAICompat(ctx, target, req)
	}
}

// StreamChat executes a streaming cross-protocol chat completion, invoking onChunk
// for every text, reasoning, tool-call, and usage delta.
func (a *TextAdapter) StreamChat(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest, onChunk func(model.CanonicalStreamChunk) error) (model.CanonicalChatResponse, error) {
	req.Stream = true
	switch target.Route.Protocol {
	case model.ProtocolAnthropic:
		return a.streamAnthropic(ctx, target, req, onChunk)
	case model.ProtocolGemini:
		return a.streamGemini(ctx, target, req, onChunk)
	default:
		return a.streamOpenAICompat(ctx, target, req, onChunk)
	}
}

// Embed executes OpenAI-compatible or Volcengine Ark multimodal embeddings.
func (a *TextAdapter) Embed(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
	if target.Route.Protocol == model.ProtocolArkEmbedding {
		return a.embedArk(ctx, target, req)
	}
	return a.embedOpenAI(ctx, target, req)
}

// --- OpenAI Chat Completions (OpenAI, OpenRouter, DeepSeek, Ark, Vercel, Custom) ---

func buildOpenAIChatBody(target model.ResolvedTarget, req model.CanonicalChatRequest) ([]byte, error) {
	payload := map[string]any{
		"model":    target.UpstreamModel,
		"messages": req.Messages,
		"stream":   req.Stream,
	}
	if req.Stream {
		// Always request terminal usage in streaming mode so usage is never silently lost.
		payload["stream_options"] = map[string]any{"include_usage": true}
	}
	if req.MaxTokens != nil {
		payload["max_tokens"] = *req.MaxTokens
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if req.FrequencyPenalty != nil {
		payload["frequency_penalty"] = *req.FrequencyPenalty
	}
	if req.PresencePenalty != nil {
		payload["presence_penalty"] = *req.PresencePenalty
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if len(req.Stop) > 0 {
		payload["stop"] = req.Stop
	}
	if len(req.Tools) > 0 {
		payload["tools"] = req.Tools
		if len(req.ToolChoice) > 0 && string(req.ToolChoice) != "null" {
			payload["tool_choice"] = req.ToolChoice
		}
		// Safely guard parallel_tool_calls: ONLY send when tools exist and tool_choice != "none".
		if req.ParallelToolCalls != nil && !isToolChoiceNone(req.ToolChoice) {
			payload["parallel_tool_calls"] = *req.ParallelToolCalls
		}
	}
	if len(req.ResponseFormat) > 0 && string(req.ResponseFormat) != "null" {
		payload["response_format"] = req.ResponseFormat
	}
	if req.ReasoningEffort != "" {
		payload["reasoning_effort"] = req.ReasoningEffort
	}
	if req.User != "" {
		payload["user"] = req.User
	}
	if req.UpstreamProvider != "" && strings.Contains(strings.ToLower(target.BaseURL), "ai-gateway.vercel.sh") {
		payload["providerOptions"] = map[string]any{
			"gateway": map[string]any{"only": []string{req.UpstreamProvider}},
		}
	}
	return json.Marshal(payload)
}

func (a *TextAdapter) chatOpenAICompat(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildOpenAIChatBody(target, req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := strings.TrimRight(target.BaseURL, "/") + "/chat/completions"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	var parsed struct {
		ID      string `json:"id"`
		Model   string `json:"model"`
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content          string           `json:"content"`
				ReasoningContent string           `json:"reasoning_content"`
				Reasoning        string           `json:"reasoning"`
				ToolCalls        []model.ToolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage *openAIUsage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalChatResponse{}, fmt.Errorf("decode openai response: %w", err)
	}
	out := model.CanonicalChatResponse{
		ID:                fallbackID(parsed.ID),
		Model:             target.Model.Code,
		ProviderRequestID: firstNonEmpty(resp.Header.Get("x-request-id"), parsed.ID),
		Usage:             normalizeOpenAIUsage(parsed.Usage),
	}
	if len(parsed.Choices) > 0 {
		c := parsed.Choices[0]
		out.Content = c.Message.Content
		out.ReasoningContent = firstNonEmpty(c.Message.ReasoningContent, c.Message.Reasoning)
		out.ToolCalls = c.Message.ToolCalls
		out.FinishReason = fallbackFinish(c.FinishReason)
	}
	return out, nil
}

func (a *TextAdapter) streamOpenAICompat(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest, onChunk func(model.CanonicalStreamChunk) error) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildOpenAIChatBody(target, req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := strings.TrimRight(target.BaseURL, "/") + "/chat/completions"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(resp.Body)
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	var (
		contentBuf   strings.Builder
		reasoningBuf strings.Builder
		toolMap      = make(map[int]*model.ToolCall)
		toolOrder    []int
		res          = model.CanonicalChatResponse{
			ID:                "chatcmpl-" + uuid.NewString()[:12],
			Model:             target.Model.Code,
			ProviderRequestID: resp.Header.Get("x-request-id"),
			Usage:             model.Usage{Source: "missing"},
		}
	)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var evt struct {
			ID      string `json:"id"`
			Choices []struct {
				FinishReason string `json:"finish_reason"`
				Delta        struct {
					Content          string `json:"content"`
					ReasoningContent string `json:"reasoning_content"`
					Reasoning        string `json:"reasoning"`
					ToolCalls        []struct {
						Index    int    `json:"index"`
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
			} `json:"choices"`
			Usage *openAIUsage `json:"usage"`
		}
		if json.Unmarshal([]byte(data), &evt) != nil {
			continue
		}
		if evt.ID != "" {
			res.ID = evt.ID
			if res.ProviderRequestID == "" {
				res.ProviderRequestID = evt.ID
			}
		}
		if evt.Usage != nil {
			u := normalizeOpenAIUsage(evt.Usage)
			res.Usage = u
			if onChunk != nil {
				if err := onChunk(model.CanonicalStreamChunk{ID: res.ID, Usage: &u, ProviderRequestID: res.ProviderRequestID}); err != nil {
					return res, err
				}
			}
		}
		if len(evt.Choices) == 0 {
			continue
		}
		c := evt.Choices[0]
		if c.FinishReason != "" {
			res.FinishReason = c.FinishReason
		}
		rDelta := firstNonEmpty(c.Delta.ReasoningContent, c.Delta.Reasoning)
		if c.Delta.Content != "" || rDelta != "" {
			contentBuf.WriteString(c.Delta.Content)
			reasoningBuf.WriteString(rDelta)
			if onChunk != nil {
				if err := onChunk(model.CanonicalStreamChunk{
					ID:                res.ID,
					TextDelta:         c.Delta.Content,
					ReasoningDelta:    rDelta,
					ProviderRequestID: res.ProviderRequestID,
				}); err != nil {
					return res, err
				}
			}
		}
		for _, tc := range c.Delta.ToolCalls {
			acc, ok := toolMap[tc.Index]
			if !ok {
				acc = &model.ToolCall{Type: "function"}
				toolMap[tc.Index] = acc
				toolOrder = append(toolOrder, tc.Index)
			}
			if tc.ID != "" {
				acc.ID = tc.ID
			}
			if tc.Function.Name != "" {
				acc.Function.Name += tc.Function.Name
			}
			if tc.Function.Arguments != "" {
				acc.Function.Arguments += tc.Function.Arguments
			}
			if onChunk != nil {
				if err := onChunk(model.CanonicalStreamChunk{
					ID:                res.ID,
					HasToolCallDelta:  true,
					ToolCallIndex:     tc.Index,
					ToolCallID:        tc.ID,
					ToolCallName:      tc.Function.Name,
					ToolCallArgsDelta: tc.Function.Arguments,
					ProviderRequestID: res.ProviderRequestID,
				}); err != nil {
					return res, err
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return res, &UpstreamError{DefinitelyPreSend: false, FailureCode: "stream_read_error", Cause: err}
	}
	res.Content = contentBuf.String()
	res.ReasoningContent = reasoningBuf.String()
	res.FinishReason = fallbackFinish(res.FinishReason)
	for _, idx := range toolOrder {
		res.ToolCalls = append(res.ToolCalls, *toolMap[idx])
	}
	return res, nil
}

// --- OpenAI Responses API ---

func (a *TextAdapter) chatOpenAIResponses(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest) (model.CanonicalChatResponse, error) {
	systemText, inputItems := translateMessagesToResponsesInput(req.Messages)
	payload := map[string]any{
		"model": target.UpstreamModel,
		"input": inputItems,
	}
	if systemText != "" {
		payload["instructions"] = systemText
	}
	if req.MaxTokens != nil {
		payload["max_output_tokens"] = *req.MaxTokens
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if req.ReasoningEffort != "" {
		payload["reasoning"] = map[string]any{"effort": req.ReasoningEffort}
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := strings.TrimRight(target.BaseURL, "/") + "/responses"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("Content-Type", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}
	var parsed struct {
		ID         string `json:"id"`
		OutputText string `json:"output_text"`
		Output     []struct {
			Type      string `json:"type"`
			CallID    string `json:"call_id"`
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
			Content   []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
		Usage *struct {
			InputTokens        int64 `json:"input_tokens"`
			OutputTokens       int64 `json:"output_tokens"`
			TotalTokens        int64 `json:"total_tokens"`
			InputTokensDetails struct {
				CachedTokens int64 `json:"cached_tokens"`
			} `json:"input_tokens_details"`
			OutputTokensDetails struct {
				ReasoningTokens int64 `json:"reasoning_tokens"`
			} `json:"output_tokens_details"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalChatResponse{}, fmt.Errorf("decode responses payload: %w", err)
	}
	var text strings.Builder
	var calls []model.ToolCall
	for _, item := range parsed.Output {
		switch item.Type {
		case "message":
			for _, part := range item.Content {
				text.WriteString(part.Text)
			}
		case "function_call":
			calls = append(calls, model.ToolCall{
				ID:       item.CallID,
				Type:     "function",
				Function: model.ToolCallFunction{Name: item.Name, Arguments: item.Arguments},
			})
		}
	}
	content := text.String()
	if content == "" {
		content = parsed.OutputText
	}
	u := model.Usage{Source: "missing"}
	if parsed.Usage != nil {
		u = model.Usage{
			InputTokens:       parsed.Usage.InputTokens,
			CachedInputTokens: parsed.Usage.InputTokensDetails.CachedTokens,
			OutputTokens:      parsed.Usage.OutputTokens,
			ReasoningTokens:   parsed.Usage.OutputTokensDetails.ReasoningTokens,
			TotalTokens:       parsed.Usage.TotalTokens,
			Source:            "provider_usage",
		}
		if u.TotalTokens == 0 {
			u.TotalTokens = u.InputTokens + u.OutputTokens
		}
	}
	finish := "stop"
	if len(calls) > 0 {
		finish = "tool_calls"
	}
	return model.CanonicalChatResponse{
		ID:                fallbackID(parsed.ID),
		Model:             target.Model.Code,
		Content:           content,
		ToolCalls:         calls,
		FinishReason:      finish,
		Usage:             u,
		ProviderRequestID: firstNonEmpty(resp.Header.Get("x-request-id"), parsed.ID),
	}, nil
}

// --- Anthropic Messages API (Full Cross-Protocol + Full SSE + Safe Parallel Tools) ---

func buildAnthropicBody(target model.ResolvedTarget, req model.CanonicalChatRequest) ([]byte, error) {
	systemParts, msgs := translateMessagesToAnthropic(req.Messages)
	maxTokens := 4096
	if req.MaxTokens != nil && *req.MaxTokens > 0 {
		maxTokens = *req.MaxTokens
	}
	payload := map[string]any{
		"model":      target.UpstreamModel,
		"max_tokens": maxTokens,
		"messages":   msgs,
		"stream":     req.Stream,
	}
	if len(systemParts) > 0 {
		payload["system"] = strings.Join(systemParts, "\n\n")
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if len(req.Stop) > 0 {
		payload["stop_sequences"] = req.Stop
	}
	if budget := reasoningBudgetForEffort(req.ReasoningEffort); budget > 0 {
		payload["thinking"] = map[string]any{"type": "enabled", "budget_tokens": budget}
	}
	if len(req.Tools) > 0 {
		anthTools := translateOpenAIToolsToAnthropic(req.Tools)
		if len(anthTools) > 0 {
			payload["tools"] = anthTools
			if tc := translateToolChoiceToAnthropic(req.ToolChoice, req.ParallelToolCalls); tc != nil {
				payload["tool_choice"] = tc
			}
		}
	}
	return json.Marshal(payload)
}

func (a *TextAdapter) chatAnthropic(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildAnthropicBody(target, req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := anthropicMessagesURL(target.BaseURL)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("x-api-key", strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("anthropic-version", "2023-06-01")
	httpReq.Header.Set("Content-Type", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	var parsed struct {
		ID         string `json:"id"`
		StopReason string `json:"stop_reason"`
		Content    []struct {
			Type     string          `json:"type"`
			Text     string          `json:"text"`
			Thinking string          `json:"thinking"`
			ID       string          `json:"id"`
			Name     string          `json:"name"`
			Input    json.RawMessage `json:"input"`
		} `json:"content"`
		Usage *anthropicUsage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalChatResponse{}, fmt.Errorf("decode anthropic response: %w", err)
	}
	var text, reasoning strings.Builder
	var calls []model.ToolCall
	for _, blk := range parsed.Content {
		switch blk.Type {
		case "text":
			text.WriteString(blk.Text)
		case "thinking":
			reasoning.WriteString(blk.Thinking)
		case "tool_use":
			args := string(blk.Input)
			if args == "" {
				args = "{}"
			}
			calls = append(calls, model.ToolCall{
				ID:       blk.ID,
				Type:     "function",
				Function: model.ToolCallFunction{Name: blk.Name, Arguments: args},
			})
		}
	}
	return model.CanonicalChatResponse{
		ID:                fallbackID(parsed.ID),
		Model:             target.Model.Code,
		Content:           text.String(),
		ReasoningContent:  reasoning.String(),
		ToolCalls:         calls,
		FinishReason:      mapAnthropicStopReason(parsed.StopReason),
		Usage:             normalizeAnthropicUsage(parsed.Usage),
		ProviderRequestID: firstNonEmpty(resp.Header.Get("request-id"), parsed.ID),
	}, nil
}

func (a *TextAdapter) streamAnthropic(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest, onChunk func(model.CanonicalStreamChunk) error) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildAnthropicBody(target, req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := anthropicMessagesURL(target.BaseURL)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("x-api-key", strings.TrimSpace(target.Secret.APIKey))
	httpReq.Header.Set("anthropic-version", "2023-06-01")
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(resp.Body)
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	var (
		contentBuf   strings.Builder
		reasoningBuf strings.Builder
		toolIdx      = -1
		toolMap      = make(map[int]*model.ToolCall)
		blockToTool  = make(map[int]int)
		usageAcc     anthropicUsage
		hasUsage     bool
		res          = model.CanonicalChatResponse{
			ID:                "msg-" + uuid.NewString()[:12],
			Model:             target.Model.Code,
			ProviderRequestID: resp.Header.Get("request-id"),
			Usage:             model.Usage{Source: "missing"},
		}
	)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		var evt struct {
			Type    string `json:"type"`
			Index   int    `json:"index"`
			Message *struct {
				ID    string          `json:"id"`
				Usage *anthropicUsage `json:"usage"`
			} `json:"message"`
			ContentBlock *struct {
				Type string `json:"type"`
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"content_block"`
			Delta *struct {
				Type        string `json:"type"`
				Text        string `json:"text"`
				Thinking    string `json:"thinking"`
				PartialJSON string `json:"partial_json"`
				StopReason  string `json:"stop_reason"`
			} `json:"delta"`
			Usage *anthropicUsage `json:"usage"`
		}
		if json.Unmarshal([]byte(data), &evt) != nil {
			continue
		}
		switch evt.Type {
		case "message_start":
			if evt.Message != nil {
				if evt.Message.ID != "" {
					res.ID = evt.Message.ID
					if res.ProviderRequestID == "" {
						res.ProviderRequestID = evt.Message.ID
					}
				}
				if evt.Message.Usage != nil {
					hasUsage = true
					usageAcc.InputTokens = evt.Message.Usage.InputTokens
					usageAcc.CacheReadInputTokens = evt.Message.Usage.CacheReadInputTokens
					usageAcc.CacheCreationInputTokens = evt.Message.Usage.CacheCreationInputTokens
				}
			}
		case "content_block_start":
			if evt.ContentBlock != nil && evt.ContentBlock.Type == "tool_use" {
				toolIdx++
				blockToTool[evt.Index] = toolIdx
				toolMap[toolIdx] = &model.ToolCall{
					ID:       evt.ContentBlock.ID,
					Type:     "function",
					Function: model.ToolCallFunction{Name: evt.ContentBlock.Name},
				}
				if onChunk != nil {
					if err := onChunk(model.CanonicalStreamChunk{
						ID:                res.ID,
						HasToolCallDelta:  true,
						ToolCallIndex:     toolIdx,
						ToolCallID:        evt.ContentBlock.ID,
						ToolCallName:      evt.ContentBlock.Name,
						ProviderRequestID: res.ProviderRequestID,
					}); err != nil {
						return res, err
					}
				}
			}
		case "content_block_delta":
			if evt.Delta == nil {
				continue
			}
			switch evt.Delta.Type {
			case "text_delta":
				contentBuf.WriteString(evt.Delta.Text)
				if onChunk != nil {
					if err := onChunk(model.CanonicalStreamChunk{ID: res.ID, TextDelta: evt.Delta.Text, ProviderRequestID: res.ProviderRequestID}); err != nil {
						return res, err
					}
				}
			case "thinking_delta":
				reasoningBuf.WriteString(evt.Delta.Thinking)
				if onChunk != nil {
					if err := onChunk(model.CanonicalStreamChunk{ID: res.ID, ReasoningDelta: evt.Delta.Thinking, ProviderRequestID: res.ProviderRequestID}); err != nil {
						return res, err
					}
				}
			case "input_json_delta":
				if ti, ok := blockToTool[evt.Index]; ok {
					toolMap[ti].Function.Arguments += evt.Delta.PartialJSON
					if onChunk != nil {
						if err := onChunk(model.CanonicalStreamChunk{
							ID:                res.ID,
							HasToolCallDelta:  true,
							ToolCallIndex:     ti,
							ToolCallArgsDelta: evt.Delta.PartialJSON,
							ProviderRequestID: res.ProviderRequestID,
						}); err != nil {
							return res, err
						}
					}
				}
			}
		case "message_delta":
			if evt.Delta != nil && evt.Delta.StopReason != "" {
				res.FinishReason = mapAnthropicStopReason(evt.Delta.StopReason)
			}
			if evt.Usage != nil {
				hasUsage = true
				usageAcc.OutputTokens = evt.Usage.OutputTokens
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return res, &UpstreamError{DefinitelyPreSend: false, FailureCode: "stream_read_error", Cause: err}
	}
	res.Content = contentBuf.String()
	res.ReasoningContent = reasoningBuf.String()
	res.FinishReason = fallbackFinish(res.FinishReason)
	if hasUsage {
		res.Usage = normalizeAnthropicUsage(&usageAcc)
	}
	for i := 0; i <= toolIdx; i++ {
		if tc, ok := toolMap[i]; ok {
			res.ToolCalls = append(res.ToolCalls, *tc)
		}
	}
	return res, nil
}

// --- Google Gemini API (Safe: never injects parallel_tool_calls) ---

func buildGeminiBody(req model.CanonicalChatRequest) ([]byte, error) {
	systemText, contents := translateMessagesToGemini(req.Messages)
	payload := map[string]any{
		"contents": contents,
	}
	if systemText != "" {
		payload["systemInstruction"] = map[string]any{
			"parts": []map[string]any{{"text": systemText}},
		}
	}
	genCfg := map[string]any{}
	if req.Temperature != nil {
		genCfg["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		genCfg["topP"] = *req.TopP
	}
	if req.MaxTokens != nil {
		genCfg["maxOutputTokens"] = *req.MaxTokens
	}
	if len(req.Stop) > 0 {
		genCfg["stopSequences"] = req.Stop
	}
	if req.Seed != nil {
		genCfg["seed"] = *req.Seed
	}
	if budget := reasoningBudgetForEffort(req.ReasoningEffort); budget > 0 {
		genCfg["thinkingConfig"] = map[string]any{"thinkingBudget": budget, "includeThoughts": true}
	}
	if len(genCfg) > 0 {
		payload["generationConfig"] = genCfg
	}
	if len(req.Tools) > 0 {
		if decls := translateOpenAIToolsToGemini(req.Tools); len(decls) > 0 {
			payload["tools"] = []map[string]any{{"functionDeclarations": decls}}
		}
	}
	return json.Marshal(payload)
}

func (a *TextAdapter) chatGemini(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildGeminiBody(req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := geminiActionURL(target.BaseURL, target.UpstreamModel, "generateContent", target.Secret.APIKey, false)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}
	return parseGeminiResponse(target.Model.Code, resp.Header.Get("x-request-id"), raw)
}

func (a *TextAdapter) streamGemini(ctx context.Context, target model.ResolvedTarget, req model.CanonicalChatRequest, onChunk func(model.CanonicalStreamChunk) error) (model.CanonicalChatResponse, error) {
	bodyBytes, err := buildGeminiBody(req)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	endpoint := geminiActionURL(target.BaseURL, target.UpstreamModel, "streamGenerateContent", target.Secret.APIKey, true)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	applyHeaders(httpReq, target.Headers)

	resp, err := a.Client.Do(httpReq, target.AllowPrivate)
	if err != nil {
		return model.CanonicalChatResponse{}, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(resp.Body)
		return model.CanonicalChatResponse{}, ClassifyHTTPStatus(resp, string(raw))
	}

	var (
		contentBuf   strings.Builder
		reasoningBuf strings.Builder
		calls        []model.ToolCall
		res          = model.CanonicalChatResponse{
			ID:                "gem-" + uuid.NewString()[:12],
			Model:             target.Model.Code,
			ProviderRequestID: resp.Header.Get("x-request-id"),
			Usage:             model.Usage{Source: "missing"},
		}
	)
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		chunkResp, err := parseGeminiResponse(target.Model.Code, res.ProviderRequestID, []byte(data))
		if err != nil {
			continue
		}
		if chunkResp.Content != "" || chunkResp.ReasoningContent != "" {
			contentBuf.WriteString(chunkResp.Content)
			reasoningBuf.WriteString(chunkResp.ReasoningContent)
			if onChunk != nil {
				if err := onChunk(model.CanonicalStreamChunk{
					ID:                res.ID,
					TextDelta:         chunkResp.Content,
					ReasoningDelta:    chunkResp.ReasoningContent,
					ProviderRequestID: res.ProviderRequestID,
				}); err != nil {
					return res, err
				}
			}
		}
		for _, tc := range chunkResp.ToolCalls {
			idx := len(calls)
			calls = append(calls, tc)
			if onChunk != nil {
				if err := onChunk(model.CanonicalStreamChunk{
					ID:                res.ID,
					HasToolCallDelta:  true,
					ToolCallIndex:     idx,
					ToolCallID:        tc.ID,
					ToolCallName:      tc.Function.Name,
					ToolCallArgsDelta: tc.Function.Arguments,
					ProviderRequestID: res.ProviderRequestID,
				}); err != nil {
					return res, err
				}
			}
		}
		if chunkResp.Usage.Source == "provider_usage" {
			res.Usage = chunkResp.Usage
		}
		if chunkResp.FinishReason != "" {
			res.FinishReason = chunkResp.FinishReason
		}
	}
	if err := scanner.Err(); err != nil {
		return res, &UpstreamError{DefinitelyPreSend: false, FailureCode: "stream_read_error", Cause: err}
	}
	res.Content = contentBuf.String()
	res.ReasoningContent = reasoningBuf.String()
	res.ToolCalls = calls
	res.FinishReason = fallbackFinish(res.FinishReason)
	return res, nil
}

// --- Embeddings (OpenAI + Volcengine Ark Multimodal) ---

func (a *TextAdapter) embedOpenAI(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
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

func (a *TextAdapter) embedArk(ctx context.Context, target model.ResolvedTarget, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, error) {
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

// --- Translation & Usage Helpers ---

type openAIUsage struct {
	PromptTokens        int64 `json:"prompt_tokens"`
	CompletionTokens    int64 `json:"completion_tokens"`
	TotalTokens         int64 `json:"total_tokens"`
	PromptTokensDetails *struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	CompletionTokensDetails *struct {
		ReasoningTokens int64 `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
}

func normalizeOpenAIUsage(u *openAIUsage) model.Usage {
	if u == nil {
		return model.Usage{Source: "missing"}
	}
	out := model.Usage{
		InputTokens:  u.PromptTokens,
		OutputTokens: u.CompletionTokens,
		TotalTokens:  u.TotalTokens,
		Source:       "provider_usage",
	}
	if u.PromptTokensDetails != nil {
		out.CachedInputTokens = u.PromptTokensDetails.CachedTokens
	}
	if u.CompletionTokensDetails != nil {
		out.ReasoningTokens = u.CompletionTokensDetails.ReasoningTokens
	}
	if out.TotalTokens == 0 {
		out.TotalTokens = out.InputTokens + out.OutputTokens
	}
	return out
}

type anthropicUsage struct {
	InputTokens              int64 `json:"input_tokens"`
	OutputTokens             int64 `json:"output_tokens"`
	CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
}

func normalizeAnthropicUsage(u *anthropicUsage) model.Usage {
	if u == nil {
		return model.Usage{Source: "missing"}
	}
	totalInput := u.InputTokens + u.CacheReadInputTokens + u.CacheCreationInputTokens
	return model.Usage{
		InputTokens:       totalInput,
		CachedInputTokens: u.CacheReadInputTokens,
		CacheWriteTokens:  u.CacheCreationInputTokens,
		OutputTokens:      u.OutputTokens,
		TotalTokens:       totalInput + u.OutputTokens,
		Source:            "provider_usage",
	}
}

func translateMessagesToAnthropic(messages []model.CanonicalMessage) ([]string, []map[string]any) {
	var system []string
	out := make([]map[string]any, 0, len(messages))
	for _, m := range messages {
		role := strings.ToLower(strings.TrimSpace(m.Role))
		if role == "system" || role == "developer" {
			if s := extractTextContent(m.Content); s != "" {
				system = append(system, s)
			}
			continue
		}
		if role == "tool" {
			out = append(out, map[string]any{
				"role": "user",
				"content": []map[string]any{{
					"type":        "tool_result",
					"tool_use_id": m.ToolCallID,
					"content":     extractTextContent(m.Content),
				}},
			})
			continue
		}
		blocks := contentToAnthropicBlocks(m.Content)
		if role == "assistant" && len(m.ToolCalls) > 0 {
			for _, tc := range m.ToolCalls {
				var inputObj any = map[string]any{}
				if tc.Function.Arguments != "" {
					_ = json.Unmarshal([]byte(tc.Function.Arguments), &inputObj)
				}
				blocks = append(blocks, map[string]any{
					"type":  "tool_use",
					"id":    tc.ID,
					"name":  tc.Function.Name,
					"input": inputObj,
				})
			}
		}
		if len(blocks) == 0 {
			blocks = append(blocks, map[string]any{"type": "text", "text": ""})
		}
		anthRole := "user"
		if role == "assistant" {
			anthRole = "assistant"
		}
		out = append(out, map[string]any{"role": anthRole, "content": blocks})
	}
	return system, out
}

func contentToAnthropicBlocks(raw json.RawMessage) []map[string]any {
	if len(raw) == 0 {
		return nil
	}
	var str string
	if json.Unmarshal(raw, &str) == nil {
		if str == "" {
			return nil
		}
		return []map[string]any{{"type": "text", "text": str}}
	}
	var parts []map[string]any
	if json.Unmarshal(raw, &parts) != nil {
		return nil
	}
	var out []map[string]any
	for _, p := range parts {
		typ, _ := p["type"].(string)
		switch typ {
		case "text":
			if txt, _ := p["text"].(string); txt != "" {
				out = append(out, map[string]any{"type": "text", "text": txt})
			}
		case "tool_result":
			out = append(out, p)
		case "image_url":
			if img, ok := p["image_url"].(map[string]any); ok {
				if u, _ := img["url"].(string); strings.HasPrefix(u, "data:") {
					if mt, b64, ok := parseDataURL(u); ok {
						out = append(out, map[string]any{
							"type":   "image",
							"source": map[string]any{"type": "base64", "media_type": mt, "data": b64},
						})
					}
				} else if u != "" {
					out = append(out, map[string]any{
						"type":   "image",
						"source": map[string]any{"type": "url", "url": u},
					})
				}
			}
		}
	}
	return out
}

func translateMessagesToResponsesInput(messages []model.CanonicalMessage) (string, []map[string]any) {
	var sys []string
	var items []map[string]any
	for _, m := range messages {
		role := strings.ToLower(strings.TrimSpace(m.Role))
		if role == "system" || role == "developer" {
			if t := extractTextContent(m.Content); t != "" {
				sys = append(sys, t)
			}
			continue
		}
		if role == "tool" {
			items = append(items, map[string]any{
				"type":    "function_call_output",
				"call_id": m.ToolCallID,
				"output":  extractTextContent(m.Content),
			})
			continue
		}
		items = append(items, map[string]any{
			"role":    role,
			"content": extractTextContent(m.Content),
		})
	}
	return strings.Join(sys, "\n\n"), items
}

func translateMessagesToGemini(messages []model.CanonicalMessage) (string, []map[string]any) {
	var sys []string
	var contents []map[string]any
	for _, m := range messages {
		role := strings.ToLower(strings.TrimSpace(m.Role))
		if role == "system" || role == "developer" {
			if t := extractTextContent(m.Content); t != "" {
				sys = append(sys, t)
			}
			continue
		}
		gemRole := "user"
		if role == "assistant" {
			gemRole = "model"
		}
		parts := []map[string]any{}
		if txt := extractTextContent(m.Content); txt != "" {
			parts = append(parts, map[string]any{"text": txt})
		}
		for _, tc := range m.ToolCalls {
			var argsObj map[string]any
			_ = json.Unmarshal([]byte(tc.Function.Arguments), &argsObj)
			parts = append(parts, map[string]any{
				"functionCall": map[string]any{"name": tc.Function.Name, "args": argsObj},
			})
		}
		if role == "tool" {
			parts = []map[string]any{{
				"functionResponse": map[string]any{
					"name":     m.Name,
					"response": map[string]any{"result": extractTextContent(m.Content)},
				},
			}}
		}
		if len(parts) > 0 {
			contents = append(contents, map[string]any{"role": gemRole, "parts": parts})
		}
	}
	return strings.Join(sys, "\n\n"), contents
}

func translateOpenAIToolsToAnthropic(tools []json.RawMessage) []map[string]any {
	out := make([]map[string]any, 0, len(tools))
	for _, raw := range tools {
		var t struct {
			Function struct {
				Name        string          `json:"name"`
				Description string          `json:"description"`
				Parameters  json.RawMessage `json:"parameters"`
			} `json:"function"`
		}
		if json.Unmarshal(raw, &t) == nil && t.Function.Name != "" {
			schema := any(map[string]any{"type": "object", "properties": map[string]any{}})
			if len(t.Function.Parameters) > 0 {
				var parsed any
				if json.Unmarshal(t.Function.Parameters, &parsed) == nil {
					schema = parsed
				}
			}
			out = append(out, map[string]any{
				"name":         t.Function.Name,
				"description":  t.Function.Description,
				"input_schema": schema,
			})
		}
	}
	return out
}

func translateOpenAIToolsToGemini(tools []json.RawMessage) []map[string]any {
	out := make([]map[string]any, 0, len(tools))
	for _, raw := range tools {
		var t struct {
			Function struct {
				Name        string          `json:"name"`
				Description string          `json:"description"`
				Parameters  json.RawMessage `json:"parameters"`
			} `json:"function"`
		}
		if json.Unmarshal(raw, &t) == nil && t.Function.Name != "" {
			decl := map[string]any{"name": t.Function.Name, "description": t.Function.Description}
			if len(t.Function.Parameters) > 0 {
				var parsed any
				if json.Unmarshal(t.Function.Parameters, &parsed) == nil {
					decl["parameters"] = parsed
				}
			}
			out = append(out, decl)
		}
	}
	return out
}

func translateToolChoiceToAnthropic(raw json.RawMessage, parallel *bool) map[string]any {
	var choice map[string]any
	if len(raw) > 0 && string(raw) != "null" {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			switch s {
			case "none":
				return map[string]any{"type": "none"}
			case "required":
				choice = map[string]any{"type": "any"}
			case "auto":
				choice = map[string]any{"type": "auto"}
			}
		} else {
			var obj struct {
				Type     string `json:"type"`
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			}
			if json.Unmarshal(raw, &obj) == nil && obj.Function.Name != "" {
				choice = map[string]any{"type": "tool", "name": obj.Function.Name}
			}
		}
	}
	if parallel != nil {
		if choice == nil {
			choice = map[string]any{"type": "auto"}
		}
		choice["disable_parallel_tool_use"] = !*parallel
	}
	return choice
}

func parseGeminiResponse(logicalModel, reqID string, raw []byte) (model.CanonicalChatResponse, error) {
	var parsed struct {
		Candidates []struct {
			FinishReason string `json:"finishReason"`
			Content      struct {
				Parts []struct {
					Text         string `json:"text"`
					Thought      bool   `json:"thought"`
					FunctionCall *struct {
						Name string         `json:"name"`
						Args map[string]any `json:"args"`
					} `json:"functionCall"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
		UsageMetadata *struct {
			PromptTokenCount        int64 `json:"promptTokenCount"`
			CandidatesTokenCount    int64 `json:"candidatesTokenCount"`
			ThoughtsTokenCount      int64 `json:"thoughtsTokenCount"`
			CachedContentTokenCount int64 `json:"cachedContentTokenCount"`
			TotalTokenCount         int64 `json:"totalTokenCount"`
		} `json:"usageMetadata"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return model.CanonicalChatResponse{}, err
	}
	var text, reasoning strings.Builder
	var calls []model.ToolCall
	var finish string
	if len(parsed.Candidates) > 0 {
		c := parsed.Candidates[0]
		finish = mapGeminiFinishReason(c.FinishReason)
		for _, p := range c.Content.Parts {
			if p.FunctionCall != nil {
				argsBytes, _ := json.Marshal(p.FunctionCall.Args)
				calls = append(calls, model.ToolCall{
					ID:       "call_" + uuid.NewString()[:8],
					Type:     "function",
					Function: model.ToolCallFunction{Name: p.FunctionCall.Name, Arguments: string(argsBytes)},
				})
				continue
			}
			if p.Thought {
				reasoning.WriteString(p.Text)
			} else {
				text.WriteString(p.Text)
			}
		}
	}
	u := model.Usage{Source: "missing"}
	if parsed.UsageMetadata != nil {
		u = model.Usage{
			InputTokens:       parsed.UsageMetadata.PromptTokenCount,
			CachedInputTokens: parsed.UsageMetadata.CachedContentTokenCount,
			OutputTokens:      parsed.UsageMetadata.CandidatesTokenCount + parsed.UsageMetadata.ThoughtsTokenCount,
			ReasoningTokens:   parsed.UsageMetadata.ThoughtsTokenCount,
			TotalTokens:       parsed.UsageMetadata.TotalTokenCount,
			Source:            "provider_usage",
		}
		if u.TotalTokens == 0 {
			u.TotalTokens = u.InputTokens + u.OutputTokens
		}
	}
	return model.CanonicalChatResponse{
		ID:                "gem-" + uuid.NewString()[:12],
		Model:             logicalModel,
		Content:           text.String(),
		ReasoningContent:  reasoning.String(),
		ToolCalls:         calls,
		FinishReason:      finish,
		Usage:             u,
		ProviderRequestID: reqID,
	}, nil
}

func anthropicMessagesURL(baseURL string) string {
	b := strings.TrimRight(baseURL, "/")
	if strings.HasSuffix(b, "/messages") {
		return b
	}
	if !strings.HasSuffix(b, "/v1") {
		b += "/v1"
	}
	return b + "/messages"
}

func geminiActionURL(baseURL, modelID, action, apiKey string, sse bool) string {
	b := strings.TrimRight(baseURL, "/")
	if !strings.Contains(b, "/v1") {
		b += "/v1beta"
	}
	u := fmt.Sprintf("%s/models/%s:%s?key=%s", b, url.PathEscape(modelID), action, url.QueryEscape(strings.TrimSpace(apiKey)))
	if sse {
		u += "&alt=sse"
	}
	return u
}

func applyHeaders(req *http.Request, headers map[string]string) {
	for k, v := range headers {
		key := strings.TrimSpace(k)
		if key == "" || strings.EqualFold(key, "authorization") || strings.EqualFold(key, "host") || strings.EqualFold(key, "content-length") {
			continue
		}
		req.Header.Set(key, strings.TrimSpace(v))
	}
}

func isToolChoiceNone(raw json.RawMessage) bool {
	var s string
	return json.Unmarshal(raw, &s) == nil && strings.EqualFold(strings.TrimSpace(s), "none")
}

func reasoningBudgetForEffort(effort string) int {
	switch strings.ToLower(strings.TrimSpace(effort)) {
	case "low":
		return 2048
	case "medium":
		return 8192
	case "high", "xhigh", "max":
		return 16384
	default:
		return 0
	}
}

func extractTextContent(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		var b strings.Builder
		for _, p := range parts {
			if p.Text != "" {
				b.WriteString(p.Text)
			}
		}
		return b.String()
	}
	return ""
}

func parseDataURL(raw string) (string, string, bool) {
	idx := strings.Index(raw, ",")
	if idx < 0 {
		return "", "", false
	}
	meta := strings.TrimPrefix(raw[:idx], "data:")
	mt := strings.Split(meta, ";")[0]
	if mt == "" {
		mt = "image/png"
	}
	return mt, raw[idx+1:], true
}

func mapAnthropicStopReason(reason string) string {
	switch reason {
	case "end_turn", "stop_sequence":
		return "stop"
	case "max_tokens":
		return "length"
	case "tool_use":
		return "tool_calls"
	default:
		return fallbackFinish(reason)
	}
}

func mapGeminiFinishReason(reason string) string {
	switch strings.ToUpper(reason) {
	case "STOP":
		return "stop"
	case "MAX_TOKENS":
		return "length"
	case "SAFETY", "RECITATION":
		return "content_filter"
	default:
		return strings.ToLower(reason)
	}
}

func fallbackID(id string) string {
	if strings.TrimSpace(id) != "" {
		return id
	}
	return "chatcmpl-" + uuid.NewString()[:12]
}

func fallbackFinish(reason string) string {
	if strings.TrimSpace(reason) == "" {
		return "stop"
	}
	return reason
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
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
