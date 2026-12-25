package aigateway

import (
	"encoding/json"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type messagesCodec struct{}

func (messagesCodec) ExtractMessages(fields map[string]json.RawMessage) (string, []map[string]any, error) {
	var systemParts []string
	var messages []map[string]any
	if raw, ok := fields["system"]; ok {
		if s := extractPlainText(raw); s != "" {
			systemParts = append(systemParts, s)
		}
	}
	var rawMessages []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	}
	if json.Unmarshal(fields["messages"], &rawMessages) != nil || len(rawMessages) == 0 {
		return "", nil, domain.ErrInvalid
	}
	toolNames := map[string]string{}
	for _, m := range rawMessages {
		var plain string
		if json.Unmarshal(m.Content, &plain) == nil {
			messages = append(messages, map[string]any{"role": m.Role, "content": plain})
			continue
		}
		var blocks []map[string]json.RawMessage
		if json.Unmarshal(m.Content, &blocks) != nil {
			return "", nil, domain.ErrInvalid
		}
		var parts []map[string]any
		var toolResults []map[string]any
		for _, b := range blocks {
			var kind string
			_ = json.Unmarshal(b["type"], &kind)
			switch kind {
			case "text":
				var t string
				_ = json.Unmarshal(b["text"], &t)
				parts = append(parts, map[string]any{"type": "text", "text": t})
			case "tool_use":
				var id, name string
				var input any = map[string]any{}
				_ = json.Unmarshal(b["id"], &id)
				_ = json.Unmarshal(b["name"], &name)
				_ = json.Unmarshal(b["input"], &input)
				toolNames[id] = name
				parts = append(parts, map[string]any{
					"type":       "tool-call",
					"toolCallId": id,
					"toolName":   name,
					"input":      input,
				})
			case "tool_result":
				var id string
				_ = json.Unmarshal(b["tool_use_id"], &id)
				outText := extractPlainText(b["content"])
				name := toolNames[id]
				if name == "" {
					name = "tool"
				}
				toolResults = append(toolResults, map[string]any{
					"type":       "tool-result",
					"toolCallId": id,
					"toolName":   name,
					"output":     map[string]any{"type": "text", "value": outText},
				})
			}
		}
		if len(toolResults) > 0 {
			messages = append(messages, map[string]any{"role": "tool", "content": toolResults})
		} else if len(parts) > 0 {
			messages = append(messages, map[string]any{"role": m.Role, "content": parts})
		}
	}
	return strings.Join(systemParts, "\n"), messages, nil
}

func (messagesCodec) ExtractTool(item map[string]json.RawMessage) (string, string, json.RawMessage, error) {
	var name, desc string
	_ = json.Unmarshal(item["name"], &name)
	_ = json.Unmarshal(item["description"], &desc)
	return name, desc, item["input_schema"], nil
}

func (messagesCodec) SynthesizeResponse(
	upstreamModel, id, text, finishReason string,
	toolCalls []*contract.GatewayToolCall,
	usage domain.Usage,
) (json.RawMessage, error) {
	stop := "end_turn"
	if finishReason == "length" {
		stop = "max_tokens"
	}
	blocks := make([]map[string]any, 0, 1+len(toolCalls))
	if text != "" || len(toolCalls) == 0 {
		blocks = append(blocks, map[string]any{"type": "text", "text": text})
	}
	for _, tc := range toolCalls {
		var input any = map[string]any{}
		if len(tc.GetInputJSON()) > 0 {
			_ = json.Unmarshal(tc.GetInputJSON(), &input)
		}
		blocks = append(blocks, map[string]any{
			"type":  "tool_use",
			"id":    tc.GetToolCallID(),
			"name":  tc.GetToolName(),
			"input": input,
		})
	}
	if len(toolCalls) > 0 {
		stop = "tool_use"
	}
	return json.Marshal(map[string]any{
		"id":          id,
		"type":        "message",
		"role":        "assistant",
		"model":       upstreamModel,
		"content":     blocks,
		"stop_reason": stop,
		"usage": map[string]any{
			"input_tokens":                usage.Input - usage.CacheRead - usage.CacheWrite,
			"cache_read_input_tokens":     usage.CacheRead,
			"cache_creation_input_tokens": usage.CacheWrite,
			"output_tokens":               usage.Output,
		},
	})
}

func (messagesCodec) StreamDeltaEvent(_, _, delta string) (provider.Event, bool) {
	data, _ := json.Marshal(map[string]any{
		"type":  "content_block_delta",
		"index": 0,
		"delta": map[string]any{"type": "text_delta", "text": delta},
	})
	return provider.Event{Event: "content_block_delta", Data: string(data)}, true
}

func (messagesCodec) StreamTerminalEvents(
	_, _, _ string,
	_ json.RawMessage,
	_ domain.Usage,
) []provider.Event {
	return []provider.Event{{Event: "message_stop", Data: `{"type":"message_stop"}`}}
}
