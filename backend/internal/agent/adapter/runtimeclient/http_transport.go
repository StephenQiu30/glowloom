package runtimeclient

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpclient"
)

type httpGatewayTransport struct {
	baseURL string
	token   string
	client  *http.Client
}

func newHTTPGatewayTransport(origin, token string) (*httpGatewayTransport, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || len(token) < 32 {
		return nil, fmt.Errorf("invalid Agent HTTP gateway configuration")
	}
	transport := runtimeTransport.Clone()
	transport.MaxConnsPerHost = 64
	transport.ResponseHeaderTimeout = 60 * time.Second
	return &httpGatewayTransport{
		baseURL: strings.TrimRight(origin, "/"),
		token:   token,
		client: httpclient.NewHTTPClient(
			httpclient.WithTransport(transport),
			httpclient.WithNoTimeout(),
		),
	}, nil
}

func (h *httpGatewayTransport) doJSON(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, h.baseURL+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+h.token)
	req.Header.Set("X-Agent-Audience", "ai-gateway")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return h.client.Do(req)
}

func cloneValues(values url.Values) url.Values {
	out := make(url.Values, len(values))
	for k, v := range values {
		cp := make([]string, len(v))
		copy(cp, v)
		out[k] = cp
	}
	return out
}

func (c *RuntimeClient) httpDoJSON(ctx context.Context, method, path string, query url.Values, body any) (*http.Response, error) {
	u := c.httpOrigin + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.httpToken)
	req.Header.Set("X-Agent-Audience", "agent")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return c.httpRaw.Do(req)
}

// ListBuiltinSkills fetches Agent's builtin and published skill descriptors over HTTP.
func (c *RuntimeClient) ListBuiltinSkills(ctx context.Context, projectID uuid.UUID) ([]agentdomain.SkillVersion, error) {
	if c == nil {
		return nil, agentdomain.ErrUnavailable
	}
	query := url.Values{}
	if projectID != uuid.Nil {
		query.Set("project_id", projectID.String())
	}
	callCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	resp, err := c.httpDoJSON(callCtx, http.MethodGet, "/internal/agent/skills", query, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, agentdomain.ErrUnavailable
	}
	var payload struct {
		Skills []contract.BuiltinSkill `json:"skills"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	return catalogVersions(payload.Skills), nil
}

func catalogVersions(items []contract.BuiltinSkill) []agentdomain.SkillVersion {
	skills := make([]agentdomain.SkillVersion, 0, len(items))
	for _, skill := range items {
		version := skill.Version
		if version == "" {
			version = "builtin"
		}
		skills = append(skills, agentdomain.SkillVersion{
			SkillID:         uuid.NewSHA1(uuid.NameSpaceOID, []byte("glowloom:agent:builtin:"+skill.Name)),
			BuiltinName:     skill.Name,
			Name:            skill.Title,
			Description:     skill.Description,
			PreviewImage:    skill.PreviewImage,
			GenerationKind:  skill.GenerationKind,
			Version:         version,
			ResourceHash:    skill.Digest,
			Enabled:         true,
			Scope:           skill.Scope,
			DeliveryKind:    skill.DeliveryKind,
			DeliveryKinds:   slices.Clone(skill.DeliveryKinds),
			DeliveryCount:   skill.DeliveryCount,
			DeliveryShape:   skill.DeliveryShape,
			RequiredInput:   skill.RequiredInput,
			FlowEligible:    skill.FlowEligible,
			Entries:         slices.Clone(skill.Entries),
			Role:            skill.Role,
			ReasoningEffort: skill.ReasoningEffort,
			SourceKind:      skill.SourceKind,
		})
	}
	return skills
}

// AdmitDirectCreation submits an ordinary creation form command to Agent over HTTP.
func (c *RuntimeClient) AdmitDirectCreation(ctx context.Context, command *contract.DirectCreationRequest) (*contract.DirectCreationResponse, error) {
	if c == nil || command == nil {
		return nil, agentdomain.ErrUnavailable
	}
	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Agent accepts an array for all four actions and rejects JSON null.
	excluded := command.ExcludedOperationIDs
	if excluded == nil {
		excluded = []string{}
	}
	body := map[string]any{
		"action":                 int32(command.Action),
		"idempotency_key":        command.IdempotencyKey,
		"operation_id":           command.OperationID,
		"excluded_operation_ids": excluded,
		"quote_items_json":       string(command.QuoteItemsJSON),
	}
	if actor := command.Actor; actor != nil {
		actorMap := map[string]any{
			"session_id":       actor.SessionID,
			"credential_epoch": actor.CredentialEpoch,
			"platform_epoch":   actor.PlatformEpoch,
			"platform_role":    actor.PlatformRole,
			"role":             actor.Role,
		}
		if id := actor.Identity; id != nil {
			actorMap["identity"] = map[string]any{
				"actor_id":   id.ActorID,
				"org_id":     id.OrgID,
				"scope_id":   id.ScopeID,
				"project_id": id.ProjectID,
			}
		}
		body["actor"] = actorMap
	}
	resp, err := c.httpDoJSON(callCtx, http.MethodPost, "/internal/agent/direct-creations", nil, body)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	var out struct {
		StatusCode  int32  `json:"status_code"`
		ProblemCode string `json:"problem_code"`
		PayloadJSON string `json:"payload_json"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &contract.DirectCreationResponse{
		StatusCode:  out.StatusCode,
		ProblemCode: out.ProblemCode,
		PayloadJSON: []byte(out.PayloadJSON),
	}, nil
}

func gatewayCandidatesToJSON(items []*contract.GatewayCandidateChannel) []map[string]any {
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		m := map[string]any{
			"channel_id":            item.ChannelID,
			"provider_id":           item.ProviderID,
			"protocol":              item.Protocol,
			"base_url":              item.BaseURL,
			"upstream_model_id":     item.UpstreamModelID,
			"api_key":               item.APIKey,
			"credential_version":    item.CredentialVersion,
			"purchase_revision":     item.PurchaseRevision,
			"priority":              item.Priority,
			"quota_group_id":        item.QuotaGroupID,
			"max_concurrency":       item.MaxConcurrency,
			"rpm_limit":             item.RpmLimit,
			"extra_headers":         item.ExtraHeaders,
			"allow_private_network": item.AllowPrivateNetwork,
			"supports_streaming":    item.SupportsStreaming,
		}
		if item.RouteID != "" {
			m["route_id"] = item.RouteID
		}
		if item.CredentialID != "" {
			m["credential_id"] = item.CredentialID
		}
		if item.Weight > 0 {
			m["weight"] = item.Weight
		}
		if item.TextDriver != nil {
			m["text_driver"] = *item.TextDriver
		}
		if item.AuthorizedAttemptID != nil {
			m["authorized_attempt_id"] = *item.AuthorizedAttemptID
		}
		out = append(out, m)
	}
	return out
}

func gatewayTextRequestToJSON(req *contract.GatewayTextRequest) (map[string]any, error) {
	var messages []any
	if len(req.MessagesJSON) > 0 {
		if err := json.Unmarshal(req.MessagesJSON, &messages); err != nil {
			return nil, err
		}
	}
	tools := make([]map[string]any, 0, len(req.Tools))
	for _, t := range req.Tools {
		var schema map[string]any
		if len(t.InputSchemaJSON) > 0 {
			_ = json.Unmarshal(t.InputSchemaJSON, &schema)
		}
		tools = append(tools, map[string]any{
			"name":         t.Name,
			"description":  t.Description,
			"input_schema": schema,
		})
	}
	payload := map[string]any{
		"session_id":              req.SessionID,
		"run_id":                  req.RunID,
		"request_id":              req.RequestID,
		"idempotency_key":         req.IdempotencyKey,
		"model_key":               req.ModelKey,
		"model_release_id":        req.ModelReleaseID,
		"freeze_id":               req.FreezeID,
		"system_prompt":           req.SystemPrompt,
		"messages":                messages,
		"tools":                   tools,
		"max_output_tokens":       req.MaxOutputTokens,
		"reasoning_effort":        req.ReasoningEffort,
		"reasoning_budget_tokens": req.ReasoningBudgetTokens,
		"timeout_ms":              req.TimeoutMs,
		"candidates":              gatewayCandidatesToJSON(req.Candidates),
	}
	if req.Approval != nil {
		for _, m := range req.Candidates {
			if m == nil || m.APIKey != "" || m.AuthorizedAttemptID != nil || m.AllowPrivateNetwork || len(m.ExtraHeaders) != 0 || m.MemberReleaseID == "" {
				return nil, application.ErrNotSent
			}
		}
		payload["approval"] = req.Approval
		payload["candidates"] = req.Candidates
	}
	if id := req.Identity; id != nil {
		payload["identity"] = map[string]any{
			"actor_id":   id.ActorID,
			"org_id":     id.OrgID,
			"scope_id":   id.ScopeID,
			"project_id": id.ProjectID,
		}
	}
	if req.Temperature != nil {
		payload["temperature"] = *req.Temperature
	}
	if req.TopP != nil {
		payload["top_p"] = *req.TopP
	}
	if req.Seed != nil {
		payload["seed"] = *req.Seed
	}
	if req.PresencePenalty != nil {
		payload["presence_penalty"] = *req.PresencePenalty
	}
	if req.FrequencyPenalty != nil {
		payload["frequency_penalty"] = *req.FrequencyPenalty
	}
	if len(req.StopSequences) > 0 {
		payload["stop_sequences"] = req.StopSequences
	}
	if req.ToolChoice != nil && *req.ToolChoice != "" {
		payload["tool_choice"] = *req.ToolChoice
	}
	if req.ToolName != nil && *req.ToolName != "" {
		payload["tool_name"] = *req.ToolName
	}
	if req.ParallelToolCalls != nil {
		payload["parallel_tool_calls"] = *req.ParallelToolCalls
	}
	return payload, nil
}

type httpUsagePayload struct {
	InputTokens       int64  `json:"input_tokens"`
	CachedInputTokens int64  `json:"cached_input_tokens"`
	CacheWriteTokens  int64  `json:"cache_write_tokens"`
	OutputTokens      int64  `json:"output_tokens"`
	ReasoningTokens   int64  `json:"reasoning_tokens"`
	TotalTokens       int64  `json:"total_tokens"`
	Source            string `json:"source"`
}

func (u *httpUsagePayload) toContract() *contract.GatewayNormalizedUsage {
	if u == nil {
		return nil
	}
	return &contract.GatewayNormalizedUsage{
		InputTokens:       u.InputTokens,
		CachedInputTokens: u.CachedInputTokens,
		CacheWriteTokens:  u.CacheWriteTokens,
		OutputTokens:      u.OutputTokens,
		ReasoningTokens:   u.ReasoningTokens,
		TotalTokens:       u.TotalTokens,
		Source:            u.Source,
	}
}

func classifyHTTPGatewayError(statusCode int, code, msg string, receivedAny bool) error {
	if !receivedAny && statusCode == http.StatusBadRequest {
		return fmt.Errorf("%w: %s", gwdomain.ErrInvalid, msg)
	}
	if !receivedAny && statusCode == http.StatusServiceUnavailable && isProvenPreSendErrorCode(code) {
		return fmt.Errorf("%w: %s", application.ErrNotSent, msg)
	}
	return gwdomain.ErrUnknown
}

func (h *httpGatewayTransport) generateText(ctx context.Context, req *contract.GatewayTextRequest) (*contract.GatewayTextResponse, error) {
	body, err := gatewayTextRequestToJSON(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", gwdomain.ErrInvalid, err)
	}
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/text", body)
	if err != nil {
		return nil, gwdomain.ErrUnknown
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		var errBody struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		return nil, classifyHTTPGatewayError(resp.StatusCode, errBody.Error, errBody.Message, false)
	}
	var out struct {
		DispatchID        string            `json:"dispatch_id"`
		AttemptID         string            `json:"attempt_id"`
		ProviderRequestID string            `json:"provider_request_id"`
		Text              string            `json:"text"`
		Reasoning         string            `json:"reasoning"`
		FinishReason      string            `json:"finish_reason"`
		SettlementStatus  string            `json:"settlement_status"`
		Usage             *httpUsagePayload `json:"usage"`
		RawUsage          json.RawMessage   `json:"raw_usage"`
		ToolCalls         []struct {
			ToolCallID string          `json:"tool_call_id"`
			ToolName   string          `json:"tool_name"`
			Input      json.RawMessage `json:"input"`
		} `json:"tool_calls"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, gwdomain.ErrUnknown
	}
	toolCalls := make([]*contract.GatewayToolCall, 0, len(out.ToolCalls))
	for _, tc := range out.ToolCalls {
		toolCalls = append(toolCalls, &contract.GatewayToolCall{
			ToolCallID: tc.ToolCallID,
			ToolName:   tc.ToolName,
			InputJSON:  tc.Input,
		})
	}
	return &contract.GatewayTextResponse{
		DispatchID:        out.DispatchID,
		AttemptID:         out.AttemptID,
		ProviderRequestID: out.ProviderRequestID,
		Text:              out.Text,
		Reasoning:         out.Reasoning,
		ToolCalls:         toolCalls,
		FinishReason:      out.FinishReason,
		Usage:             out.Usage.toContract(),
		RawUsageJSON:      out.RawUsage,
		SettlementStatus:  out.SettlementStatus,
	}, nil
}

func (h *httpGatewayTransport) streamText(ctx context.Context, req *contract.GatewayTextRequest, onFrame func(*contract.GatewayStreamFrame) error) error {
	body, err := gatewayTextRequestToJSON(req)
	if err != nil {
		return fmt.Errorf("%w: %w", gwdomain.ErrInvalid, err)
	}
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/text/stream", body)
	if err != nil {
		return gwdomain.ErrUnknown
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		var errBody struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		return classifyHTTPGatewayError(resp.StatusCode, errBody.Error, errBody.Message, false)
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	receivedAny := false
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data: ") {
			continue
		}
		var raw struct {
			DispatchID        string            `json:"dispatch_id"`
			AttemptID         string            `json:"attempt_id"`
			FrameType         string            `json:"frame_type"`
			TextDelta         string            `json:"text_delta"`
			ReasoningDelta    string            `json:"reasoning_delta"`
			FinishReason      string            `json:"finish_reason"`
			ProviderRequestID string            `json:"provider_request_id"`
			ErrorCode         string            `json:"error_code"`
			ErrorMessage      string            `json:"error_message"`
			SettlementStatus  string            `json:"settlement_status"`
			Usage             *httpUsagePayload `json:"usage"`
			RawUsage          json.RawMessage   `json:"raw_usage"`
			ToolCall          *struct {
				ToolCallID string          `json:"tool_call_id"`
				ToolName   string          `json:"tool_name"`
				Input      json.RawMessage `json:"input"`
			} `json:"tool_call"`
		}
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &raw); err != nil {
			return gwdomain.ErrUnknown
		}
		if raw.FrameType == "error" {
			if !receivedAny && isProvenPreSendErrorCode(raw.ErrorCode) &&
				raw.ProviderRequestID == "" && raw.Usage == nil && len(raw.RawUsage) == 0 && raw.ToolCall == nil &&
				raw.TextDelta == "" && raw.ReasoningDelta == "" && raw.FinishReason == "" {
				return fmt.Errorf("%w: %s", application.ErrNotSent, raw.ErrorMessage)
			}
			return fmt.Errorf("%w: %s (%s)", gwdomain.ErrUnknown, raw.ErrorCode, raw.ErrorMessage)
		}
		receivedAny = true
		frame := &contract.GatewayStreamFrame{
			DispatchID:        raw.DispatchID,
			AttemptID:         raw.AttemptID,
			FrameType:         raw.FrameType,
			TextDelta:         raw.TextDelta,
			ReasoningDelta:    raw.ReasoningDelta,
			FinishReason:      raw.FinishReason,
			ProviderRequestID: raw.ProviderRequestID,
			Usage:             raw.Usage.toContract(),
			RawUsageJSON:      raw.RawUsage,
			ErrorCode:         raw.ErrorCode,
			ErrorMessage:      raw.ErrorMessage,
			SettlementStatus:  raw.SettlementStatus,
		}
		if raw.ToolCall != nil {
			frame.ToolCall = &contract.GatewayToolCall{
				ToolCallID: raw.ToolCall.ToolCallID,
				ToolName:   raw.ToolCall.ToolName,
				InputJSON:  raw.ToolCall.Input,
			}
		}
		if onFrame != nil {
			if cbErr := onFrame(frame); cbErr != nil {
				return cbErr
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return gwdomain.ErrUnknown
	}
	return nil
}

func (h *httpGatewayTransport) generateEmbedding(ctx context.Context, req *contract.GatewayEmbeddingRequest) (*contract.GatewayEmbeddingResponse, error) {
	body := map[string]any{
		"request_id":       req.RequestID,
		"idempotency_key":  req.IdempotencyKey,
		"model_key":        req.ModelKey,
		"model_release_id": req.ModelReleaseID,
		"freeze_id":        req.FreezeID,
		"values":           req.Values,
		"timeout_ms":       req.TimeoutMs,
		"candidates":       gatewayCandidatesToJSON(req.Candidates),
	}
	if req.EmbeddingInstruction != nil {
		body["embedding_instruction"] = *req.EmbeddingInstruction
	}
	if req.MaxInputTokens != nil {
		body["max_input_tokens"] = *req.MaxInputTokens
	}
	if req.EmbeddingDimensions != nil {
		body["embedding_dimensions"] = *req.EmbeddingDimensions
	}
	if id := req.Identity; id != nil {
		body["identity"] = map[string]any{
			"actor_id":   id.ActorID,
			"org_id":     id.OrgID,
			"scope_id":   id.ScopeID,
			"project_id": id.ProjectID,
		}
	}
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/embeddings", body)
	if err != nil {
		return nil, gwdomain.ErrUnknown
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		var errBody struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		return nil, classifyHTTPGatewayError(resp.StatusCode, errBody.Error, errBody.Message, false)
	}
	var out struct {
		DispatchID        string            `json:"dispatch_id"`
		AttemptID         string            `json:"attempt_id"`
		ProviderRequestID string            `json:"provider_request_id"`
		SettlementStatus  string            `json:"settlement_status"`
		Usage             *httpUsagePayload `json:"usage"`
		Embeddings        []struct {
			Values []float64 `json:"values"`
		} `json:"embeddings"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, gwdomain.ErrUnknown
	}
	vecs := make([]*contract.GatewayEmbeddingVector, 0, len(out.Embeddings))
	for _, e := range out.Embeddings {
		vecs = append(vecs, &contract.GatewayEmbeddingVector{Values: e.Values})
	}
	return &contract.GatewayEmbeddingResponse{
		DispatchID:        out.DispatchID,
		AttemptID:         out.AttemptID,
		ProviderRequestID: out.ProviderRequestID,
		Embeddings:        vecs,
		Usage:             out.Usage.toContract(),
		SettlementStatus:  out.SettlementStatus,
	}, nil
}

func (h *httpGatewayTransport) acknowledgeSettlement(ctx context.Context, req *contract.AcknowledgeSettlementRequest) error {
	body := map[string]any{
		"released_before_send": req.ReleasedBeforeSend,
		"provider_failed":      req.GetProviderFailed(),
		"dispatch_id":          req.DispatchID,
		"attempt_id":           req.AttemptID,
		"request_id":           req.RequestID,
		"scope_id":             req.ScopeID,
		"model_release_id":     req.ModelReleaseID,
		"provider_request_id":  req.ProviderRequestID,
	}
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/settlements/ack", body)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return gwdomain.ErrUnknown
	}
	var out struct {
		Acknowledged bool `json:"acknowledged"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return err
	}
	if !out.Acknowledged {
		return gwdomain.ErrConflict
	}
	return nil
}

func (h *httpGatewayTransport) selectChannel(ctx context.Context, req *contract.GatewaySelectionRequest) (*contract.GatewaySelectionResponse, error) {
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/channels/select", map[string]any{
		"candidates": gatewayCandidatesToJSON(req.Candidates),
	})
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, gwdomain.ErrUnavailable
	}
	var out struct {
		ChannelID string `json:"channel_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &contract.GatewaySelectionResponse{ChannelID: out.ChannelID}, nil
}

func mediaDispatchToJSON(d *contract.GatewayMediaDispatch) map[string]any {
	out := map[string]any{
		"request_id":       d.RequestID,
		"attempt_id":       d.AttemptID,
		"model_release_id": d.ModelReleaseID,
		"model_key":        d.ModelKey,
	}
	if id := d.Identity; id != nil {
		out["identity"] = map[string]any{
			"actor_id":   id.ActorID,
			"org_id":     id.OrgID,
			"scope_id":   id.ScopeID,
			"project_id": id.ProjectID,
		}
	}
	return out
}

func (h *httpGatewayTransport) getMediaTask(ctx context.Context, binding *contract.GatewayMediaDispatch) (string, error) {
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/media/tasks/lookup", mediaDispatchToJSON(binding))
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", gwdomain.ErrUnavailable
	}
	var out struct {
		TaskID string `json:"task_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	return out.TaskID, nil
}

func (h *httpGatewayTransport) getImageFailure(ctx context.Context, binding *contract.GatewayMediaDispatch) (string, error) {
	body := mediaDispatchToJSON(binding)
	body["operation"] = "image.generate"
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/media/tasks/lookup", body)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", gwdomain.ErrUnavailable
	}
	var out struct {
		Code string `json:"failure_code"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1024)).Decode(&out); err != nil {
		return "", err
	}
	// Older Agents only return task_id. Never expose raw diagnostics.
	switch out.Code {
	case "provider_request_limited", "provider_rate_limited", "provider_insufficient_quota":
		return out.Code, nil
	default:
		return "", nil
	}
}

func (h *httpGatewayTransport) generateMedia(ctx context.Context, req *contract.GatewayMediaRequest) (*contract.GatewayMediaChunk, error) {
	if req == nil || len(req.Payload) > 64<<20 {
		return nil, application.ErrNotSent
	}
	body := map[string]any{
		"adapter":        req.Adapter,
		"base_url":       req.BaseURL,
		"api_key":        req.APIKey,
		"timeout_ms":     req.TimeoutMs,
		"operation":      req.Operation,
		"model_id":       req.ModelID,
		"task_id":        req.TaskID,
		"request_id":     req.RequestID,
		"payload_base64": base64.StdEncoding.EncodeToString(req.Payload),
	}
	if req.NativePath != nil {
		body["native_path"] = *req.NativePath
	}
	if ch := req.Channel; ch != nil {
		body["channel"] = gatewayCandidatesToJSON([]*contract.GatewayCandidateChannel{ch})[0]
	}
	if d := req.Dispatch; d != nil {
		body["dispatch"] = mediaDispatchToJSON(d)
	}
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/media", body)
	if err != nil {
		return nil, gwdomain.ErrUnknown
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusServiceUnavailable {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		if errBody.Error == "provider_pre_send_failed" {
			return nil, application.ErrNotSent
		}
	}
	if resp.StatusCode != http.StatusOK {
		return nil, gwdomain.ErrUnknown
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, (64<<20)+1))
	if err != nil || len(data) == 0 || len(data) > 64<<20 {
		return nil, gwdomain.ErrUnknown
	}
	upstreamStatus, _ := strconv.Atoi(resp.Header.Get("X-Upstream-Status"))
	dispatchID := resp.Header.Get("X-Dispatch-Id")
	attemptID := resp.Header.Get("X-Attempt-Id")
	return &contract.GatewayMediaChunk{
		Data:        data,
		HTTPStatus:  uint32(max(upstreamStatus, 0)),
		ContentType: resp.Header.Get("Content-Type"),
		RequestID:   resp.Header.Get("X-Provider-Request-Id"),
		DispatchID:  &dispatchID,
		AttemptID:   &attemptID,
	}, nil
}

func (h *httpGatewayTransport) estimateVideoTokens(ctx context.Context, terms gwdomain.VideoTokenTerms) (int64, error) {
	callCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	resp, err := h.doJSON(callCtx, http.MethodPost, "/internal/gateway/video/estimate-tokens", map[string]any{
		"duration_seconds":  terms.Seconds,
		"width":             terms.Geometry.Width,
		"height":            terms.Geometry.Height,
		"frames_per_second": terms.FramesPerSecond,
		"pixels_per_token":  terms.PixelsPerToken,
		"minimum_tokens":    terms.MinimumTokens,
		"maximum_tokens":    terms.MaximumTokens,
	})
	if err != nil {
		return 0, fmt.Errorf("%w: estimate video tokens: %w", gwdomain.ErrUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnprocessableEntity {
		return 0, gwdomain.ErrInvalid
	}
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("%w: estimate video tokens status %d", gwdomain.ErrUnavailable, resp.StatusCode)
	}
	var out struct {
		Tokens int64 `json:"tokens"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return 0, fmt.Errorf("%w: decode video tokens: %w", gwdomain.ErrUnavailable, err)
	}
	return out.Tokens, nil
}

// Keep an independent template even if the process later wraps the default round tripper.
var runtimeTransport = http.DefaultTransport.(*http.Transport).Clone()
