package aigateway

import (
	"encoding/json"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type chatCodec struct{}

func (chatCodec) ExtractMessages(fields map[string]json.RawMessage) (string, []map[string]any, error) {
	var rawMessages []struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCallID string          `json:"tool_call_id"`
		ToolCalls  []struct {
			ID       string `json:"id"`
			Function struct {
				Name      string `json:"name"`
				Arguments string `json:"arguments"`
			} `json:"function"`
		} `json:"tool_calls"`
	}
	if json.Unmarshal(fields["messages"], &rawMessages) != nil || len(rawMessages) == 0 {
		return "", nil, domain.ErrInvalid
	}
	var systemParts []string
	var messages []map[string]any
	toolNames := map[string]string{}
	for _, m := range rawMessages {
		text := extractPlainText(m.Content)
		switch m.Role {
		case "system", "developer":
			if text != "" {
				systemParts = append(systemParts, text)
			}
		case "user":
			messages = append(messages, map[string]any{"role": "user", "content": text})
		case "assistant":
			if len(m.ToolCalls) > 0 {
				parts := make([]map[string]any, 0, len(m.ToolCalls)+1)
				if text != "" {
					parts = append(parts, map[string]any{"type": "text", "text": text})
				}
				for _, tc := range m.ToolCalls {
					toolNames[tc.ID] = tc.Function.Name
					var parsedInput any = map[string]any{}
					_ = json.Unmarshal([]byte(tc.Function.Arguments), &parsedInput)
					parts = append(parts, map[string]any{
						"type":       "tool-call",
						"toolCallId": tc.ID,
						"toolName":   tc.Function.Name,
						"input":      parsedInput,
					})
				}
				messages = append(messages, map[string]any{"role": "assistant", "content": parts})
			} else {
				messages = append(messages, map[string]any{"role": "assistant", "content": text})
			}
		case "tool":
			toolName := toolNames[m.ToolCallID]
			if toolName == "" {
				toolName = "tool"
			}
			messages = append(messages, map[string]any{
				"role": "tool",
				"content": []map[string]any{{
					"type":       "tool-result",
					"toolCallId": m.ToolCallID,
					"toolName":   toolName,
					"output":     map[string]any{"type": "text", "value": text},
				}},
			})
		}
	}
	return strings.Join(systemParts, "\n"), messages, nil
}

func (chatCodec) ExtractTool(item map[string]json.RawMessage) (string, string, json.RawMessage, error) {
	var fn struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	}
	if json.Unmarshal(item["function"], &fn) != nil {
		return "", "", nil, domain.ErrInvalid
	}
	return fn.Name, fn.Description, fn.Parameters, nil
}

func (chatCodec) SynthesizeResponse(
	upstreamModel, id, text, finishReason string,
	toolCalls []*contract.GatewayToolCall,
	usage domain.Usage,
) (json.RawMessage, error) {
	finish := "stop"
	if finishReason == "length" {
		finish = "length"
	}
	message := map[string]any{"role": "assistant", "content": text}
	if len(toolCalls) > 0 {
		finish = "tool_calls"
		calls := make([]map[string]any, 0, len(toolCalls))
		for _, tc := range toolCalls {
			args := string(tc.GetInputJSON())
			if args == "" {
				args = "{}"
			}
			calls = append(calls, map[string]any{
				"id":   tc.GetToolCallID(),
				"type": "function",
				"function": map[string]any{
					"name":      tc.GetToolName(),
					"arguments": args,
				},
			})
		}
		message["tool_calls"] = calls
	}
	u := map[string]any{
		"prompt_tokens":     usage.Input,
		"completion_tokens": usage.Output,
		"total_tokens":      usage.Input + usage.Output,
	}
	if usage.CacheRead > 0 {
		u["prompt_tokens_details"] = map[string]any{"cached_tokens": usage.CacheRead}
	}
	return json.Marshal(map[string]any{
		"id":      id,
		"object":  "chat.completion",
		"model":   upstreamModel,
		"choices": []map[string]any{{"index": 0, "message": message, "finish_reason": finish}},
		"usage":   u,
	})
}

func (chatCodec) StreamDeltaEvent(streamID, upstreamModel, delta string) (provider.Event, bool) {
	data, _ := json.Marshal(map[string]any{
		"id":     streamID,
		"object": "chat.completion.chunk",
		"model":  upstreamModel,
		"choices": []map[string]any{{
			"index":         0,
			"delta":         map[string]any{"content": delta},
			"finish_reason": nil,
		}},
	})
	return provider.Event{Data: string(data)}, true
}

func (chatCodec) StreamTerminalEvents(
	streamID, upstreamModel, finishReason string,
	_ json.RawMessage,
	usage domain.Usage,
) []provider.Event {
	finish := "stop"
	switch finishReason {
	case "length":
		finish = "length"
	case "tool-calls", "tool_calls":
		finish = "tool_calls"
	}
	finalChunk, _ := json.Marshal(map[string]any{
		"id":     streamID,
		"object": "chat.completion.chunk",
		"model":  upstreamModel,
		"choices": []map[string]any{{
			"index":         0,
			"delta":         map[string]any{},
			"finish_reason": finish,
		}},
		"usage": map[string]any{
			"prompt_tokens":     usage.Input,
			"completion_tokens": usage.Output,
			"total_tokens":      usage.Input + usage.Output,
		},
	})
	return []provider.Event{
		{Data: string(finalChunk)},
		{Data: "[DONE]"},
	}
}
