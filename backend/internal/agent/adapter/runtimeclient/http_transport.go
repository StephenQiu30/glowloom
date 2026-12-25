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
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	agentdomain "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gwdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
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
	transport := http.DefaultTransport.(*http.Transport).Clone()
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
	req.Header.Set("X-Agent-Audience", "agent")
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

func (c *RuntimeClient) listBuiltinSkillsHTTP(ctx context.Context, projectID uuid.UUID) ([]agentdomain.SkillVersion, error) {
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
		Skills []*agentpb.BuiltinSkill `json:"skills"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	return catalogVersions(&agentpb.ListBuiltinSkillsResponse{Skills: payload.Skills}), nil
}

func (c *RuntimeClient) admitDirectCreationHTTP(ctx context.Context, command *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error) {
	callCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	body := map[string]any{
		"action":                 int32(command.GetAction()),
		"idempotency_key":        command.GetIdempotencyKey(),
		"operation_id":           command.GetOperationId(),
		"excluded_operation_ids": command.GetExcludedOperationIds(),
		"quote_items_json":       string(command.GetQuoteItemsJson()),
	}
	if actor := command.GetActor(); actor != nil {
		actorMap := map[string]any{
			"session_id":       actor.GetSessionId(),
			"credential_epoch": actor.GetCredentialEpoch(),
			"platform_epoch":   actor.GetPlatformEpoch(),
			"platform_role":    actor.GetPlatformRole(),
			"role":             actor.GetRole(),
		}
		if id := actor.GetIdentity(); id != nil {
			actorMap["identity"] = map[string]any{
				"actor_id":   id.GetActorId(),
				"org_id":     id.GetOrgId(),
				"scope_id":   id.GetScopeId(),
				"project_id": id.GetProjectId(),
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
	return &agentpb.DirectCreationResponse{
		StatusCode:  out.StatusCode,
		ProblemCode: out.ProblemCode,
		PayloadJson: []byte(out.PayloadJSON),
	}, nil
}

func gatewayCandidatesToJSON(items []*agentpb.GatewayCandidateChannel) []map[string]any {
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		out = append(out, map[string]any{
			"channel_id":            item.GetChannelId(),
			"provider_id":           item.GetProviderId(),
			"protocol":              item.GetProtocol(),
			"base_url":              item.GetBaseUrl(),
			"upstream_model_id":     item.GetUpstreamModelId(),
			"api_key":               item.GetApiKey(),
			"credential_version":    item.GetCredentialVersion(),
			"purchase_revision":     item.GetPurchaseRevision(),
			"upstream_provider":     item.GetUpstreamProvider(),
			"priority":              item.GetPriority(),
			"quota_group_id":        item.GetQuotaGroupId(),
			"text_driver":           item.GetTextDriver(),
			"authorized_attempt_id": item.GetAuthorizedAttemptId(),
			"max_concurrency":       item.GetMaxConcurrency(),
			"rpm_limit":             item.GetRpmLimit(),
			"extra_headers":         item.GetExtraHeaders(),
			"allow_private_network": item.GetAllowPrivateNetwork(),
			"supports_streaming":    item.GetSupportsStreaming(),
		})
	}
	return out
}

func gatewayTextRequestToJSON(req *agentpb.GatewayTextRequest) (map[string]any, error) {
	var messages []any
	if len(req.GetMessagesJson()) > 0 {
		if err := json.Unmarshal(req.GetMessagesJson(), &messages); err != nil {
			return nil, err
		}
	}
	tools := make([]map[string]any, 0, len(req.GetTools()))
	for _, t := range req.GetTools() {
		var schema map[string]any
		if len(t.GetInputSchemaJson()) > 0 {
			_ = json.Unmarshal(t.GetInputSchemaJson(), &schema)
		}
		tools = append(tools, map[string]any{
			"name":         t.GetName(),
			"description":  t.GetDescription(),
			"input_schema": schema,
		})
	}
	payload := map[string]any{
		"session_id":              req.GetSessionId(),
		"run_id":                  req.GetRunId(),
		"request_id":              req.GetRequestId(),
		"idempotency_key":         req.GetIdempotencyKey(),
		"model_key":               req.GetModelKey(),
		"model_release_id":        req.GetModelReleaseId(),
		"freeze_id":               req.GetFreezeId(),
		"system_prompt":           req.GetSystemPrompt(),
		"messages":                messages,
		"tools":                   tools,
		"max_output_tokens":       req.GetMaxOutputTokens(),
		"reasoning_effort":        req.GetReasoningEffort(),
		"reasoning_budget_tokens": req.GetReasoningBudgetTokens(),
		"timeout_ms":              req.GetTimeoutMs(),
		"candidates":              gatewayCandidatesToJSON(req.GetCandidates()),
	}
	if id := req.GetIdentity(); id != nil {
		payload["identity"] = map[string]any{
			"actor_id":   id.GetActorId(),
			"org_id":     id.GetOrgId(),
			"scope_id":   id.GetScopeId(),
			"project_id": id.GetProjectId(),
		}
	}
	if req.Temperature != nil {
		payload["temperature"] = req.GetTemperature()
	}
	if req.TopP != nil {
		payload["top_p"] = req.GetTopP()
	}
	if req.Seed != nil {
		payload["seed"] = req.GetSeed()
	}
	if req.PresencePenalty != nil {
		payload["presence_penalty"] = req.GetPresencePenalty()
	}
	if req.FrequencyPenalty != nil {
		payload["frequency_penalty"] = req.GetFrequencyPenalty()
	}
	if len(req.GetStopSequences()) > 0 {
		payload["stop_sequences"] = req.GetStopSequences()
	}
	if req.GetToolChoice() != "" {
		payload["tool_choice"] = req.GetToolChoice()
	}
	if req.GetToolName() != "" {
		payload["tool_name"] = req.GetToolName()
	}
	if req.ParallelToolCalls != nil {
		payload["parallel_tool_calls"] = req.GetParallelToolCalls()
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

func (u *httpUsagePayload) toProto() *agentpb.GatewayNormalizedUsage {
	if u == nil {
		return nil
	}
	return &agentpb.GatewayNormalizedUsage{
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

func (h *httpGatewayTransport) generateText(ctx context.Context, req *agentpb.GatewayTextRequest) (*agentpb.GatewayTextResponse, error) {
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
	toolCalls := make([]*agentpb.GatewayToolCall, 0, len(out.ToolCalls))
	for _, tc := range out.ToolCalls {
		toolCalls = append(toolCalls, &agentpb.GatewayToolCall{
			ToolCallId: tc.ToolCallID,
			ToolName:   tc.ToolName,
			InputJson:  tc.Input,
		})
	}
	return &agentpb.GatewayTextResponse{
		DispatchId:        out.DispatchID,
		AttemptId:         out.AttemptID,
		ProviderRequestId: out.ProviderRequestID,
		Text:              out.Text,
		Reasoning:         out.Reasoning,
		ToolCalls:         toolCalls,
		FinishReason:      out.FinishReason,
		Usage:             out.Usage.toProto(),
		RawUsageJson:      out.RawUsage,
		SettlementStatus:  out.SettlementStatus,
	}, nil
}

func (h *httpGatewayTransport) streamText(ctx context.Context, req *agentpb.GatewayTextRequest, onFrame func(*agentpb.GatewayStreamFrame) error) error {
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
		frame := &agentpb.GatewayStreamFrame{
			DispatchId:        raw.DispatchID,
			AttemptId:         raw.AttemptID,
			FrameType:         raw.FrameType,
			TextDelta:         raw.TextDelta,
			ReasoningDelta:    raw.ReasoningDelta,
			FinishReason:      raw.FinishReason,
			ProviderRequestId: raw.ProviderRequestID,
			Usage:             raw.Usage.toProto(),
			RawUsageJson:      raw.RawUsage,
			ErrorCode:         raw.ErrorCode,
			ErrorMessage:      raw.ErrorMessage,
			SettlementStatus:  raw.SettlementStatus,
		}
		if raw.ToolCall != nil {
			frame.ToolCall = &agentpb.GatewayToolCall{
				ToolCallId: raw.ToolCall.ToolCallID,
				ToolName:   raw.ToolCall.ToolName,
				InputJson:  raw.ToolCall.Input,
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

func (h *httpGatewayTransport) generateEmbedding(ctx context.Context, req *agentpb.GatewayEmbeddingRequest) (*agentpb.GatewayEmbeddingResponse, error) {
	body := map[string]any{
		"request_id":            req.GetRequestId(),
		"idempotency_key":       req.GetIdempotencyKey(),
		"model_key":             req.GetModelKey(),
		"model_release_id":      req.GetModelReleaseId(),
		"freeze_id":             req.GetFreezeId(),
		"values":                req.GetValues(),
		"timeout_ms":            req.GetTimeoutMs(),
		"candidates":            gatewayCandidatesToJSON(req.GetCandidates()),
		"embedding_instruction": req.GetEmbeddingInstruction(),
		"max_input_tokens":      req.GetMaxInputTokens(),
		"embedding_dimensions":  req.GetEmbeddingDimensions(),
	}
	if id := req.GetIdentity(); id != nil {
		body["identity"] = map[string]any{
			"actor_id":   id.GetActorId(),
			"org_id":     id.GetOrgId(),
			"scope_id":   id.GetScopeId(),
			"project_id": id.GetProjectId(),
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
	vecs := make([]*agentpb.GatewayEmbeddingVector, 0, len(out.Embeddings))
	for _, e := range out.Embeddings {
		vecs = append(vecs, &agentpb.GatewayEmbeddingVector{Values: e.Values})
	}
	return &agentpb.GatewayEmbeddingResponse{
		DispatchId:        out.DispatchID,
		AttemptId:         out.AttemptID,
		ProviderRequestId: out.ProviderRequestID,
		Embeddings:        vecs,
		Usage:             out.Usage.toProto(),
		SettlementStatus:  out.SettlementStatus,
	}, nil
}

func (h *httpGatewayTransport) acknowledgeSettlement(ctx context.Context, req *agentpb.AcknowledgeSettlementRequest) error {
	body := map[string]any{
		"released_before_send": req.GetReleasedBeforeSend(),
		"provider_failed":      req.GetProviderFailed(),
		"dispatch_id":          req.GetDispatchId(),
		"attempt_id":           req.GetAttemptId(),
		"request_id":           req.GetRequestId(),
		"scope_id":             req.GetScopeId(),
		"model_release_id":     req.GetModelReleaseId(),
		"provider_request_id":  req.GetProviderRequestId(),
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

func (h *httpGatewayTransport) selectChannel(ctx context.Context, req *agentpb.GatewaySelectionRequest) (*agentpb.GatewaySelectionResponse, error) {
	resp, err := h.doJSON(ctx, http.MethodPost, "/internal/gateway/channels/select", map[string]any{
		"candidates": gatewayCandidatesToJSON(req.GetCandidates()),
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
	return &agentpb.GatewaySelectionResponse{ChannelId: out.ChannelID}, nil
}

func mediaDispatchToJSON(d *agentpb.GatewayMediaDispatch) map[string]any {
	out := map[string]any{
		"request_id":       d.GetRequestId(),
		"attempt_id":       d.GetAttemptId(),
		"model_release_id": d.GetModelReleaseId(),
		"model_key":        d.GetModelKey(),
	}
	if id := d.GetIdentity(); id != nil {
		out["identity"] = map[string]any{
			"actor_id":   id.GetActorId(),
			"org_id":     id.GetOrgId(),
			"scope_id":   id.GetScopeId(),
			"project_id": id.GetProjectId(),
		}
	}
	return out
}

func (h *httpGatewayTransport) getMediaTask(ctx context.Context, binding *agentpb.GatewayMediaDispatch) (string, error) {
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

func (h *httpGatewayTransport) generateMedia(ctx context.Context, req *agentpb.GatewayMediaRequest) (*agentpb.GatewayMediaChunk, error) {
	if req == nil || len(req.Payload) > 64<<20 {
		return nil, application.ErrNotSent
	}
	body := map[string]any{
		"adapter":        req.GetAdapter(),
		"base_url":       req.GetBaseUrl(),
		"api_key":        req.GetApiKey(),
		"timeout_ms":     req.GetTimeoutMs(),
		"operation":      req.GetOperation(),
		"model_id":       req.GetModelId(),
		"task_id":        req.GetTaskId(),
		"request_id":     req.GetRequestId(),
		"native_path":    req.GetNativePath(),
		"payload_base64": base64.StdEncoding.EncodeToString(req.GetPayload()),
	}
	if ch := req.GetChannel(); ch != nil {
		body["channel"] = gatewayCandidatesToJSON([]*agentpb.GatewayCandidateChannel{ch})[0]
	}
	if d := req.GetDispatch(); d != nil {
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
	return &agentpb.GatewayMediaChunk{
		Data:        data,
		HttpStatus:  uint32(max(upstreamStatus, 0)),
		ContentType: resp.Header.Get("Content-Type"),
		RequestId:   resp.Header.Get("X-Provider-Request-Id"),
		DispatchId:  &dispatchID,
		AttemptId:   &attemptID,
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
