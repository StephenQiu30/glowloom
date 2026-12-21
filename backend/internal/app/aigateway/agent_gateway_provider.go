package aigateway

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// AgentGatewayTransport is the minimal gRPC transport contract consumed by AgentGatewayProvider.
type AgentGatewayTransport interface {
	SelectChannel(context.Context, *agentpb.GatewaySelectionRequest) (*agentpb.GatewaySelectionResponse, error)
	GenerateEmbedding(context.Context, *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error)
	GenerateText(ctx context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error)
	StreamText(ctx context.Context, req *agentpb.GatewayTextRequest, onFrame func(*agentpb.GatewayStreamFrame) error) error
}

var _ AgentGatewayTransport = (*runtimeclient.GatewayClient)(nil)

// ChannelKeys opens only the credential bound to the approved channel.
type ChannelKeys interface {
	UnsealCredential(gwmodel.Credential) (gwmodel.CredentialSecret, error)
}

// WithChannelKeys binds the logical-channel keyring separately from older
// RSA-encrypted credentials. No cross-format key fallback is allowed.
func (p *AgentGatewayProvider) WithChannelKeys(keys ChannelKeys) *AgentGatewayProvider {
	p.channelKeys = keys
	return p
}

func (p *AgentGatewayProvider) apiKey(d application.Dispatch) (string, error) {
	if d.Call.Model.Release == nil {
		if p.keys == nil {
			return "", application.ErrNotSent
		}
		return unsealRouteAPIKey(p.keys, d.Route)
	}
	if p.channelKeys == nil {
		return "", application.ErrNotSent
	}
	route := d.Route
	secret, err := p.channelKeys.UnsealCredential(gwmodel.Credential{ID: route.Credential, ChannelID: route.Supplier, KeyID: route.KeyID, Ciphertext: route.Ciphertext})
	if err != nil || strings.TrimSpace(secret.APIKey) == "" || strings.ContainsAny(secret.APIKey, "\r\n\x00") {
		return "", application.ErrNotSent
	}
	return secret.APIKey, nil
}

// AgentGatewayProvider delegates synchronous text protocols (chat, responses, messages)
// to the standalone Agent AiRuntimeGateway (Vercel AI SDK), with Go handling
// media settlement, image SDK delegation, async tasks.
type AgentGatewayProvider struct {
	channelKeys ChannelKeys
	gateway     AgentGatewayTransport
	keys        provider.Keys
	media       application.Provider
}

// NewAgentGatewayProvider delegates text and vector requests to the Agent gateway.
func NewAgentGatewayProvider(gateway AgentGatewayTransport, keys provider.Keys, media application.Provider) *AgentGatewayProvider {
	return &AgentGatewayProvider{
		gateway: gateway,
		keys:    keys,
		media:   media,
	}
}

var _ application.Provider = (*AgentGatewayProvider)(nil)

// ReadImageCost retrieves the original media bill through the Go provider.
func (p *AgentGatewayProvider) ReadImageCost(ctx context.Context, route domain.Route, reference string) (domain.Usage, error) {
	if reader, ok := p.media.(imageCostReader); ok {
		return reader.ReadImageCost(ctx, route, reference)
	}
	return domain.Usage{}, domain.ErrUnavailable
}

// Send executes one committed dispatch attempt via Agent AiRuntimeGateway for text protocols.
func (p *AgentGatewayProvider) Send(ctx context.Context, d application.Dispatch, emit func(json.RawMessage) error) (domain.Receipt, error) {
	if p == nil {
		return domain.Receipt{}, domain.ErrUnavailable
	}
	if d.Route.Protocol == "media" {
		if p.media == nil {
			return domain.Receipt{}, domain.ErrUnavailable
		}
		return p.media.Send(ctx, d, emit)
	}
	if p.gateway == nil || d.Route.Protocol != d.Call.Model.Protocol {
		return domain.Receipt{}, application.ErrNotSent
	}
	startedAt := time.Now().UTC()
	if release := d.Call.Model.Release; release != nil && (!d.Call.Deadline.After(startedAt) || !d.Call.Deadline.Before(release.ValidUntil)) {
		return domain.Receipt{}, application.ErrNotSent
	}
	if !d.Route.Purchase.AvailableAt(startedAt) || !d.Route.Purchase.AvailableAt(d.Call.Deadline) {
		return domain.Receipt{}, application.ErrNotSent
	}

	apiKey, err := p.apiKey(d)
	if err != nil {
		return domain.Receipt{}, application.ErrNotSent
	}

	if d.Route.Protocol == domain.EmbeddingProtocol {
		return p.embed(ctx, d, apiKey)
	}
	req, err := buildGatewayTextRequest(d, apiKey, startedAt)
	if err != nil {
		return domain.Receipt{}, application.ErrNotSent
	}

	if !d.Call.Stream {
		return p.sendUnary(ctx, d, req, startedAt)
	}
	return p.sendStreaming(ctx, d, req, emit, startedAt)
}

func (p *AgentGatewayProvider) sendUnary(ctx context.Context, d application.Dispatch, req *agentpb.GatewayTextRequest, startedAt time.Time) (domain.Receipt, error) {
	resp, err := p.gateway.GenerateText(ctx, req)
	if err != nil {
		return domain.Receipt{}, err
	}
	if d.Call.Model.Release != nil && len(resp.GetToolCalls()) > 0 {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt, err := billedTextReceipt(d, resp, startedAt)
	if err != nil {
		return domain.Receipt{}, err
	}
	body, err := synthesizeNativeResponseBody(
		d.Route.Protocol,
		d.Route.UpstreamModel,
		d.Call.ID,
		resp.GetProviderRequestId(),
		resp.GetText(),
		resp.GetFinishReason(),
		resp.GetToolCalls(),
		receipt.Usage,
	)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt.Body = body
	return receipt, nil
}

func (p *AgentGatewayProvider) sendStreaming(ctx context.Context, d application.Dispatch, req *agentpb.GatewayTextRequest, emit func(json.RawMessage) error, startedAt time.Time) (domain.Receipt, error) {
	var (
		textBuilder strings.Builder
		toolCalls   []*agentpb.GatewayToolCall
		events      []json.RawMessage
		finishFrame *agentpb.GatewayStreamFrame
	)
	streamID := "gw-" + d.Call.ID.String()

	emitEvent := func(ev provider.Event) error {
		encoded, err := json.Marshal(ev)
		if err != nil {
			return err
		}
		events = append(events, encoded)
		if emit != nil {
			return emit(encoded)
		}
		return nil
	}

	err := p.gateway.StreamText(ctx, req, func(frame *agentpb.GatewayStreamFrame) error {
		if finishFrame != nil {
			return domain.ErrUnknown
		}
		switch frame.GetFrameType() {
		case "text_delta":
			delta := frame.GetTextDelta()
			if delta == "" {
				return nil
			}
			textBuilder.WriteString(delta)
			ev, ok := buildStreamDeltaEvent(d.Route.Protocol, streamID, d.Route.UpstreamModel, delta)
			if ok {
				return emitEvent(ev)
			}
		case "tool_call":
			if d.Call.Model.Release != nil {
				return domain.ErrUnknown
			}
			if tc := frame.GetToolCall(); tc != nil {
				toolCalls = append(toolCalls, tc)
			}
		case "finish":
			finishFrame = frame
		}
		return nil
	})
	if err != nil {
		return domain.Receipt{}, err
	}
	if finishFrame == nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt, err := billedTextReceipt(d, finishFrame, startedAt)
	if err != nil {
		return domain.Receipt{}, err
	}
	body, err := synthesizeNativeResponseBody(
		d.Route.Protocol,
		d.Route.UpstreamModel,
		d.Call.ID,
		receipt.UpstreamID,
		textBuilder.String(),
		finishFrame.GetFinishReason(),
		toolCalls,
		receipt.Usage,
	)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	for _, terminal := range buildStreamTerminalEvents(d.Route.Protocol, streamID, d.Route.UpstreamModel, finishFrame.GetFinishReason(), body, receipt.Usage) {
		if err := emitEvent(terminal); err != nil {
			return domain.Receipt{}, domain.ErrUnknown
		}
	}
	receipt.Body, receipt.Events = body, events
	return receipt, nil
}

func buildGatewayTextRequest(d application.Dispatch, apiKey string, now time.Time) (*agentpb.GatewayTextRequest, error) {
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

	candidate := buildGatewayCandidateProto(d.Route, apiKey, d.Route.MaxConcurrency, d.Route.RPMLimit, d.Call.Model.Stream)
	req := &agentpb.GatewayTextRequest{
		Identity: &agentpb.Identity{
			ActorId:   d.Call.Actor.String(),
			OrgId:     d.Call.Scope.String(),
			ScopeId:   d.Call.Scope.String(),
			ProjectId: projectID,
		},
		RequestId:       d.Attempt.String(),
		IdempotencyKey:  attemptKey,
		ModelKey:        d.Call.Model.Name,
		RunId:           runID,
		SystemPrompt:    systemPrompt,
		MessagesJson:    messagesJSON,
		Tools:           tools,
		MaxOutputTokens: maxOutput,
		Temperature:     temperature,
		TimeoutMs:       timeoutMS,
		ModelReleaseId:  d.Call.Model.ID.String(),
		FreezeId:        d.Call.ID.String(),
		Candidates:      []*agentpb.GatewayCandidateChannel{candidate},
	}
	if d.OrgID != uuid.Nil {
		req.Identity.OrgId = d.OrgID.String()
	}
	if release := d.Call.Model.Release; release != nil {
		req.RequestId = d.Call.ID.String()
		req.IdempotencyKey = d.Call.ID.String()
		req.ModelReleaseId = release.ID.String()
		candidate.TextDriver = &release.Driver
	}
	if err := applyGatewayOptions(req, fields); err != nil {
		return nil, err
	}
	return req, nil
}

// Normalize the three validated wire formats before crossing the RPC boundary.
func applyGatewayOptions(req *agentpb.GatewayTextRequest, fields map[string]json.RawMessage) error {
	for name, target := range map[string]any{"top_p": &req.TopP, "frequency_penalty": &req.FrequencyPenalty, "presence_penalty": &req.PresencePenalty, "seed": &req.Seed, "parallel_tool_calls": &req.ParallelToolCalls} {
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
	var systemParts []string
	var messages []map[string]any

	switch protocol {
	case "chat":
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

	case "responses":
		if raw, ok := fields["instructions"]; ok {
			if s := extractPlainText(raw); s != "" {
				systemParts = append(systemParts, s)
			}
		}
		var plainInput string
		if json.Unmarshal(fields["input"], &plainInput) == nil {
			messages = append(messages, map[string]any{"role": "user", "content": plainInput})
		} else {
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
		}

	case "messages":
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

	default:
		return "", nil, domain.ErrInvalid
	}

	if len(messages) == 0 {
		return "", nil, domain.ErrInvalid
	}
	return strings.Join(systemParts, "\n"), messages, nil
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

func extractGatewayTools(protocol string, raw json.RawMessage) ([]*agentpb.GatewayToolDefinition, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var list []map[string]json.RawMessage
	if json.Unmarshal(raw, &list) != nil {
		return nil, domain.ErrInvalid
	}
	out := make([]*agentpb.GatewayToolDefinition, 0, len(list))
	for _, item := range list {
		var name, desc string
		var schema json.RawMessage
		switch protocol {
		case "chat":
			var fn struct {
				Name        string          `json:"name"`
				Description string          `json:"description"`
				Parameters  json.RawMessage `json:"parameters"`
			}
			if json.Unmarshal(item["function"], &fn) != nil {
				return nil, domain.ErrInvalid
			}
			name, desc, schema = fn.Name, fn.Description, fn.Parameters
		case "responses":
			_ = json.Unmarshal(item["name"], &name)
			_ = json.Unmarshal(item["description"], &desc)
			schema = item["parameters"]
		case "messages":
			_ = json.Unmarshal(item["name"], &name)
			_ = json.Unmarshal(item["description"], &desc)
			schema = item["input_schema"]
		}
		if name == "" || len(schema) == 0 {
			return nil, domain.ErrInvalid
		}
		out = append(out, &agentpb.GatewayToolDefinition{
			Name:            name,
			Description:     desc,
			InputSchemaJson: schema,
		})
	}
	return out, nil
}

// Both unary and terminal stream results carry the same metering contract.
type textResult interface {
	GetDispatchId() string
	GetAttemptId() string
	GetRawUsageJson() []byte
	GetUsage() *agentpb.GatewayNormalizedUsage
	GetProviderRequestId() string
	GetFinishReason() string
}

func billedTextReceipt(d application.Dispatch, result textResult, started time.Time) (domain.Receipt, error) {
	u := result.GetUsage()
	usage, err := convertGatewayUsage(u)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt := domain.Receipt{Usage: usage, UpstreamID: strings.TrimSpace(result.GetProviderRequestId())}
	if release := d.Call.Model.Release; release != nil {
		// Only the upstream alias and the exact reviewed snapshot are equivalent.
		// Match all nullable supplier fields against the normalized RPC. A
		// missing cached-input counter cannot be decoded as a billable zero.
		var evidence struct {
			Model  string `json:"model"`
			Tier   string `json:"service_tier"`
			Input  *int64 `json:"prompt_tokens"`
			Cached *int64 `json:"cached_tokens"`
			Output *int64 `json:"completion_tokens"`
			Total  *int64 `json:"total_tokens"`
		}
		dispatch, de := uuid.Parse(result.GetDispatchId())
		attempt, ae := uuid.Parse(result.GetAttemptId())
		if de != nil || ae != nil || dispatch == uuid.Nil || attempt == uuid.Nil || receipt.UpstreamID == "" ||
			(result.GetFinishReason() != "stop" && result.GetFinishReason() != "length") ||
			json.Unmarshal(result.GetRawUsageJson(), &evidence) != nil || evidence.Tier != "default" ||
			(evidence.Model != d.Route.UpstreamModel && evidence.Model != release.ResponseModel) ||
			evidence.Input == nil || evidence.Cached == nil || evidence.Output == nil || evidence.Total == nil ||
			*evidence.Input != usage.Input || *evidence.Cached != usage.CacheRead || *evidence.Output != usage.Output ||
			*evidence.Total != u.GetTotalTokens() || *evidence.Total != usage.Input+usage.Output {
			return domain.Receipt{}, domain.ErrUnknown
		}
		receipt.SupplierModel = evidence.Model
		receipt.AgentDispatchID = dispatch.String()
		receipt.AgentAttemptID = attempt.String()
	}
	receipt.PurchaseMicros, err = priceTextReceipt(d, &receipt.Usage, started)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	return receipt, nil
}

func convertGatewayUsage(u *agentpb.GatewayNormalizedUsage) (domain.Usage, error) {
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
	toolCalls []*agentpb.GatewayToolCall,
	usage domain.Usage,
) (json.RawMessage, error) {
	id := strings.TrimSpace(upstreamID)
	if id == "" {
		id = callID.String()
	}

	switch protocol {
	case "chat":
		finish := "stop"
		if finishReason == "length" {
			finish = "length"
		}
		message := map[string]any{"role": "assistant", "content": text}
		if len(toolCalls) > 0 {
			finish = "tool_calls"
			calls := make([]map[string]any, 0, len(toolCalls))
			for _, tc := range toolCalls {
				args := string(tc.GetInputJson())
				if args == "" {
					args = "{}"
				}
				calls = append(calls, map[string]any{
					"id":   tc.GetToolCallId(),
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

	case "responses":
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
			args := string(tc.GetInputJson())
			if args == "" {
				args = "{}"
			}
			output = append(output, map[string]any{
				"id":        "fc_" + tc.GetToolCallId(),
				"type":      "function_call",
				"call_id":   tc.GetToolCallId(),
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

	case "messages":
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
			if len(tc.GetInputJson()) > 0 {
				_ = json.Unmarshal(tc.GetInputJson(), &input)
			}
			blocks = append(blocks, map[string]any{
				"type":  "tool_use",
				"id":    tc.GetToolCallId(),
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
	default:
		return nil, domain.ErrInvalid
	}
}

func buildStreamDeltaEvent(protocol, streamID, upstreamModel, delta string) (provider.Event, bool) {
	switch protocol {
	case "chat":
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
	case "responses":
		data, _ := json.Marshal(map[string]any{
			"type":  "response.output_text.delta",
			"delta": delta,
		})
		return provider.Event{Event: "response.output_text.delta", Data: string(data)}, true
	case "messages":
		data, _ := json.Marshal(map[string]any{
			"type":  "content_block_delta",
			"index": 0,
			"delta": map[string]any{"type": "text_delta", "text": delta},
		})
		return provider.Event{Event: "content_block_delta", Data: string(data)}, true
	default:
		return provider.Event{}, false
	}
}

func buildStreamTerminalEvents(protocol, streamID, upstreamModel, finishReason string, fullBody json.RawMessage, usage domain.Usage) []provider.Event {
	switch protocol {
	case "chat":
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
	case "responses":
		data, _ := json.Marshal(map[string]any{
			"type":     "response.completed",
			"response": fullBody,
		})
		return []provider.Event{{Event: "response.completed", Data: string(data)}}
	case "messages":
		return []provider.Event{{Event: "message_stop", Data: `{"type":"message_stop"}`}}
	default:
		return nil
	}
}

// SelectChannel never sends credentials during scheduling. Only the committed attempt opens one key.
func (p *AgentGatewayProvider) SelectChannel(ctx context.Context, routes []domain.Route) (uuid.UUID, error) {
	if p == nil || p.gateway == nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	req := &agentpb.GatewaySelectionRequest{}
	for _, r := range routes {
		req.Candidates = append(req.Candidates, buildGatewayCandidateProto(r, "", r.MaxConcurrency, r.RPMLimit, false))
	}
	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	response, err := p.gateway.SelectChannel(bounded, req)
	if err != nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	id, err := uuid.Parse(response.GetChannelId())
	if err != nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	return id, nil
}

func priceTextReceipt(d application.Dispatch, u *domain.Usage, started time.Time) (int64, error) {
	if u.Input > d.Call.Model.MaxInput || u.Output > d.Call.Model.MaxOutput {
		return 0, domain.ErrUnknown
	}
	for _, t := range []*domain.TextTariff{d.Route.Purchase.TextTariff, d.Call.Model.Price.TextTariff} {
		if t != nil && t.Schedule != "" {
			u.BillingStartedAt = started
			u.BillingReceivedAt = time.Now().UTC()
			if _, err := d.Call.Model.Price.Cost(*u); err != nil {
				return 0, err
			}
			break
		}
	}
	return d.Route.Purchase.Cost(*u)
}
