package aigateway

import (
	"encoding/json"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type responsesCodec struct{}

func (responsesCodec) ExtractMessages(fields map[string]json.RawMessage) (string, []map[string]any, error) {
	var systemParts []string
	var messages []map[string]any
	if raw, ok := fields["instructions"]; ok {
		if s := extractPlainText(raw); s != "" {
			systemParts = append(systemParts, s)
		}
	}
	var plainInput string
	if json.Unmarshal(fields["input"], &plainInput) == nil {
		messages = append(messages, map[string]any{"role": "user", "content": plainInput})
		return strings.Join(systemParts, "\n"), messages, nil
	}
	var items []map[string]json.RawMessage
	if json.Unmarshal(fields["input"], &items) != nil || len(items) == 0 {
		return "", nil, domain.ErrInvalid
	}
	toolNames := map[string]string{}
	for _, item := range items {
		var kind, role string
		_ = json.Unmarshal(item["type"], &kind)
		_ = json.Unmarshal(item["role"], &role)
		switch kind {
		case "function_call":
			var callID, name, args string
			_ = json.Unmarshal(item["call_id"], &callID)
			_ = json.Unmarshal(item["name"], &name)
			_ = json.Unmarshal(item["arguments"], &args)
			toolNames[callID] = name
			var parsed any = map[string]any{}
			_ = json.Unmarshal([]byte(args), &parsed)
			messages = append(messages, map[string]any{
				"role": "assistant",
				"content": []map[string]any{{
					"type":       "tool-call",
					"toolCallId": callID,
					"toolName":   name,
					"input":      parsed,
				}},
			})
		case "function_call_output":
			var callID, out string
			_ = json.Unmarshal(item["call_id"], &callID)
			_ = json.Unmarshal(item["output"], &out)
			name := toolNames[callID]
			if name == "" {
				name = "tool"
			}
			messages = append(messages, map[string]any{
				"role": "tool",
				"content": []map[string]any{{
					"type":       "tool-result",
					"toolCallId": callID,
					"toolName":   name,
					"output":     map[string]any{"type": "text", "value": out},
				}},
			})
		default:
			text := extractPlainText(item["content"])
			switch role {
			case "system", "developer":
				if text != "" {
					systemParts = append(systemParts, text)
				}
			case "user", "assistant":
				messages = append(messages, map[string]any{"role": role, "content": text})
			}
		}
	}
	return strings.Join(systemParts, "\n"), messages, nil
}

func (responsesCodec) ExtractTool(item map[string]json.RawMessage) (string, string, json.RawMessage, error) {
	var name, desc string
	_ = json.Unmarshal(item["name"], &name)
	_ = json.Unmarshal(item["description"], &desc)
	return name, desc, item["parameters"], nil
}

func (responsesCodec) SynthesizeResponse(
	upstreamModel, id, text, finishReason string,
	toolCalls []*contract.GatewayToolCall,
	usage domain.Usage,
) (json.RawMessage, error) {
	statusStr := "completed"
	if finishReason == "length" {
		statusStr = "incomplete"
	}
	output := make([]map[string]any, 0, 1+len(toolCalls))
	if text != "" || len(toolCalls) == 0 {
		output = append(output, map[string]any{
			"id":     "msg_" + id,
			"type":   "message",
			"status": "completed",
			"role":   "assistant",
			"content": []map[string]any{{
				"type":        "output_text",
				"text":        text,
				"annotations": []any{},
			}},
		})
	}
	for _, tc := range toolCalls {
		args := string(tc.GetInputJSON())
		if args == "" {
			args = "{}"
		}
		output = append(output, map[string]any{
			"id":        "fc_" + tc.GetToolCallID(),
			"type":      "function_call",
			"call_id":   tc.GetToolCallID(),
			"name":      tc.GetToolName(),
			"arguments": args,
			"status":    "completed",
		})
	}
	return json.Marshal(map[string]any{
		"id":     id,
		"object": "response",
		"status": statusStr,
		"model":  upstreamModel,
		"output": output,
		"usage": map[string]any{
			"input_tokens":  usage.Input,
			"output_tokens": usage.Output,
			"total_tokens":  usage.Input + usage.Output,
		},
	})
}

func (responsesCodec) StreamDeltaEvent(_, _, delta string) (provider.Event, bool) {
	data, _ := json.Marshal(map[string]any{
		"type":  "response.output_text.delta",
		"delta": delta,
	})
	return provider.Event{Event: "response.output_text.delta", Data: string(data)}, true
}

func (responsesCodec) StreamTerminalEvents(
	_, _, _ string,
	fullBody json.RawMessage,
	_ domain.Usage,
) []provider.Event {
	data, _ := json.Marshal(map[string]any{
		"type":     "response.completed",
		"response": fullBody,
	})
	return []provider.Event{{Event: "response.completed", Data: string(data)}}
}
