package aigateway

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// protocolCodec encapsulates wire-format translation for a single LLM text protocol.
type protocolCodec interface {
	ExtractMessages(fields map[string]json.RawMessage) (string, []map[string]any, error)
	ExtractTool(item map[string]json.RawMessage) (name, desc string, schema json.RawMessage, err error)
	SynthesizeResponse(upstreamModel, id, text, finishReason string, toolCalls []*contract.GatewayToolCall, usage domain.Usage) (json.RawMessage, error)
	StreamDeltaEvent(streamID, upstreamModel, delta string) (provider.Event, bool)
	StreamTerminalEvents(streamID, upstreamModel, finishReason string, fullBody json.RawMessage, usage domain.Usage) []provider.Event
}

var textProtocolCodecs = map[string]protocolCodec{
	"chat":      chatCodec{},
	"responses": responsesCodec{},
	"messages":  messagesCodec{},
}

func codecForProtocol(protocol string) (protocolCodec, bool) {
	codec, ok := textProtocolCodecs[protocol]
	return codec, ok
}

func buildGatewayTextRequest(d application.Dispatch, apiKey string, now time.Time) (*contract.GatewayTextRequest, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(d.Call.Raw, &fields) != nil {
		return nil, domain.ErrInvalid
	}

	systemPrompt, messages, err := extractCanonicalMessages(d.Route.Protocol, fields)
	if err != nil {
		return nil, err
	}
	messagesJSON, err := json.Marshal(messages)
	if err != nil {
		return nil, err
	}
	tools, err := extractGatewayTools(d.Route.Protocol, fields["tools"])
	if err != nil {
		return nil, err
	}

	var maxOutput int32
	for _, key := range []string{"max_completion_tokens", "max_output_tokens", "max_tokens"} {
		if raw, ok := fields[key]; ok {
			var n int32
			if json.Unmarshal(raw, &n) == nil && n > 0 {
				maxOutput = n
				break
			}
		}
	}
	var temperature *float64
	if raw, ok := fields["temperature"]; ok {
		var t float64
		if json.Unmarshal(raw, &t) == nil {
			temperature = &t
		}
	}

	timeoutMS := int64(180_000)
	if !d.Call.Deadline.IsZero() {
		if rem := d.Call.Deadline.Sub(now).Milliseconds(); rem <= 1_000 {
			return nil, application.ErrNotSent
		} else if rem < timeoutMS {
			timeoutMS = rem
		}
	}

	projectID := ""
	if d.Call.Project != uuid.Nil {
		projectID = d.Call.Project.String()
	}
	runID := ""
	// SDK Run is an integration budget ID, never an Agent service run.
	if d.Call.Run != uuid.Nil && d.Call.Origin != "sdk" {
		runID = d.Call.Run.String()
	}
	attemptKey := d.Call.Key
	if d.Attempt != uuid.Nil {
		attemptKey = fmt.Sprintf("%s:attempt:%s", d.Call.Key, d.Attempt.String())
	}

	candidate := textCandidate(d.Call.Model, d.Route, d.Attempt, apiKey)
	req := &contract.GatewayTextRequest{
		Identity: &contract.Identity{
			ActorID:   d.Call.Actor.String(),
			OrgID:     d.Call.Scope.String(),
			ScopeID:   d.Call.Scope.String(),
			ProjectID: projectID,
		},
		RequestID:       d.Attempt.String(),
		IdempotencyKey:  attemptKey,
		ModelKey:        d.Call.Model.Name,
		RunID:           runID,
		SystemPrompt:    systemPrompt,
		MessagesJSON:    messagesJSON,
		Tools:           tools,
		MaxOutputTokens: maxOutput,
		Temperature:     temperature,
		TimeoutMs:       timeoutMS,
		ModelReleaseID:  d.Call.Model.VersionID().String(),
		FreezeID:        d.Call.ID.String(),
		Candidates:      []*contract.GatewayCandidateChannel{candidate},
	}
	if d.OrgID != uuid.Nil {
		req.Identity.OrgID = d.OrgID.String()
	}
	if release := d.Call.Model.Release; release != nil {
		req.RequestID = d.Call.ID.String()
		req.IdempotencyKey = d.Call.ID.String()
	}
	if err := applyGatewayOptions(req, fields); err != nil {
		return nil, err
	}
	return req, nil
}

// Normalize the three validated wire formats before crossing the RPC boundary.
func applyGatewayOptions(req *contract.GatewayTextRequest, fields map[string]json.RawMessage) error {
	for name, target := range map[string]any{
		"top_p":               &req.TopP,
		"frequency_penalty":   &req.FrequencyPenalty,
		"presence_penalty":    &req.PresencePenalty,
		"seed":                &req.Seed,
		"parallel_tool_calls": &req.ParallelToolCalls,
	} {
		if raw, ok := fields[name]; ok && json.Unmarshal(raw, target) != nil {
			return domain.ErrInvalid
		}
	}
	for _, name := range []string{"stop", "stop_sequences"} {
		if raw, ok := fields[name]; ok {
			if json.Unmarshal(raw, &req.StopSequences) != nil {
				var single string
				if json.Unmarshal(raw, &single) != nil {
					return domain.ErrInvalid
				}
				req.StopSequences = []string{single}
			}
		}
	}
	if raw, ok := fields["tool_choice"]; ok {
		var mode string
		if json.Unmarshal(raw, &mode) != nil {
			var choice struct {
				Type, Name string
				Function   struct{ Name string }
				Disable    *bool `json:"disable_parallel_tool_use"`
			}
			if json.Unmarshal(raw, &choice) != nil {
				return domain.ErrInvalid
			}
			mode = choice.Type
			switch mode {
			case "function", "tool":
				mode = "tool"
				if choice.Name == "" {
					choice.Name = choice.Function.Name
				}
				if choice.Name == "" {
					return domain.ErrInvalid
				}
				req.ToolName = &choice.Name
			case "any":
				mode = "required"
			}
			if choice.Disable != nil {
				parallel := !*choice.Disable
				req.ParallelToolCalls = &parallel
			}
		}
		req.ToolChoice = &mode
	}
	return nil
}

func extractCanonicalMessages(protocol string, fields map[string]json.RawMessage) (string, []map[string]any, error) {
	codec, ok := codecForProtocol(protocol)
	if !ok {
		return "", nil, domain.ErrInvalid
	}
	systemPrompt, messages, err := codec.ExtractMessages(fields)
	if err != nil {
		return "", nil, err
	}
	if len(messages) == 0 {
		return "", nil, domain.ErrInvalid
	}
	return systemPrompt, messages, nil
}

func extractPlainText(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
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
		var buf strings.Builder
		for _, part := range parts {
			if part.Text != "" {
				buf.WriteString(part.Text)
			}
		}
		return buf.String()
	}
	return ""
}

func extractGatewayTools(protocol string, raw json.RawMessage) ([]*contract.GatewayToolDefinition, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	codec, ok := codecForProtocol(protocol)
	if !ok {
		return nil, domain.ErrInvalid
	}
	var list []map[string]json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		return nil, domain.ErrInvalid
	}
	out := make([]*contract.GatewayToolDefinition, 0, len(list))
	for _, item := range list {
		name, desc, schema, err := codec.ExtractTool(item)
		if err != nil {
			return nil, err
		}
		if name == "" || len(schema) == 0 {
			return nil, domain.ErrInvalid
		}
		out = append(out, &contract.GatewayToolDefinition{
			Name:            name,
			Description:     desc,
			InputSchemaJSON: schema,
		})
	}
	return out, nil
}

// Both unary and terminal stream results carry the same metering contract.
type textResult interface {
	GetDispatchID() string
	GetAttemptID() string
	GetRawUsageJSON() []byte
	GetUsage() *contract.GatewayNormalizedUsage
	GetProviderRequestID() string
	GetFinishReason() string
}

func billedTextReceipt(ctx context.Context, d application.Dispatch, result textResult, started time.Time) (domain.Receipt, error) {
	if d.Pool != nil {
		id, err := uuid.Parse(result.GetAttemptID())
		if err != nil || id == uuid.Nil || result.GetDispatchID() != d.Call.ID.String() {
			return domain.Receipt{}, domain.ErrUnknown
		}
		// A terminal frame can race cancellation. Preserve bounded evidence lookup.
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		d.Attempt = id
		d.Route, started, err = d.Pool.Authority.ApprovedRoute(saveCtx, d.Call.ID, id)
		if err != nil {
			return domain.Receipt{}, domain.ErrUnknown
		}
	}
	u := result.GetUsage()
	usage, err := convertGatewayUsage(u)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	return application.MeterTextReceipt(d, application.TextEvidence{
		Usage:      usage,
		Total:      u.GetTotalTokens(),
		Raw:        result.GetRawUsageJSON(),
		ProviderID: result.GetProviderRequestID(),
		DispatchID: result.GetDispatchID(),
		AttemptID:  result.GetAttemptID(),
		Finish:     result.GetFinishReason(),
		Started:    started,
		Received:   time.Now(),
	})
}

func convertGatewayUsage(u *contract.GatewayNormalizedUsage) (domain.Usage, error) {
	if u == nil || u.GetSource() != "provider_usage" {
		return domain.Usage{}, domain.ErrUnknown
	}
	usage := domain.Usage{
		Input:      u.GetInputTokens(),
		CacheRead:  u.GetCachedInputTokens(),
		CacheWrite: u.GetCacheWriteTokens(),
		Output:     u.GetOutputTokens(),
		Reasoning:  u.GetReasoningTokens(),
	}
	if err := usage.Validate(); err != nil {
		return domain.Usage{}, err
	}
	return usage, nil
}

func synthesizeNativeResponseBody(
	protocol, upstreamModel string,
	callID uuid.UUID,
	upstreamID, text, finishReason string,
	toolCalls []*contract.GatewayToolCall,
	usage domain.Usage,
) (json.RawMessage, error) {
	codec, ok := codecForProtocol(protocol)
	if !ok {
		return nil, domain.ErrInvalid
	}
	id := strings.TrimSpace(upstreamID)
	if id == "" {
		id = callID.String()
	}
	return codec.SynthesizeResponse(upstreamModel, id, text, finishReason, toolCalls, usage)
}

func buildStreamDeltaEvent(protocol, streamID, upstreamModel, delta string) (provider.Event, bool) {
	codec, ok := codecForProtocol(protocol)
	if !ok {
		return provider.Event{}, false
	}
	return codec.StreamDeltaEvent(streamID, upstreamModel, delta)
}

func buildStreamTerminalEvents(protocol, streamID, upstreamModel, finishReason string, fullBody json.RawMessage, usage domain.Usage) []provider.Event {
	codec, ok := codecForProtocol(protocol)
	if !ok {
		return nil
	}
	return codec.StreamTerminalEvents(streamID, upstreamModel, finishReason, fullBody, usage)
}
