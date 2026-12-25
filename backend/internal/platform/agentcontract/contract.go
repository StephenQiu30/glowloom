// Package contract defines the plain HTTP+JSON wire contracts exchanged
// between the Go backend monolith and the standalone Agent runtime.
package contract

import "encoding/json"

// Identity identifies the caller, org, scope, and project for an Agent or AI Gateway request.
type Identity struct {
	ActorId   string `json:"actor_id,omitempty"`
	OrgId     string `json:"org_id,omitempty"`
	ScopeId   string `json:"scope_id,omitempty"`
	ProjectId string `json:"project_id,omitempty"`
}

func (i *Identity) GetActorId() string {
	if i == nil {
		return ""
	}
	return i.ActorId
}

func (i *Identity) GetOrgId() string {
	if i == nil {
		return ""
	}
	return i.OrgId
}

func (i *Identity) GetScopeId() string {
	if i == nil {
		return ""
	}
	return i.ScopeId
}

func (i *Identity) GetProjectId() string {
	if i == nil {
		return ""
	}
	return i.ProjectId
}

// GatewayCandidateChannel carries one authorized upstream route + credential candidate.
type GatewayCandidateChannel struct {
	ChannelId           string            `json:"channel_id,omitempty"`
	RouteId             string            `json:"route_id,omitempty"`
	CredentialId        string            `json:"credential_id,omitempty"`
	ProviderId          string            `json:"provider_id,omitempty"`
	Protocol            string            `json:"protocol,omitempty"`
	BaseUrl             string            `json:"base_url,omitempty"`
	UpstreamModelId     string            `json:"upstream_model_id,omitempty"`
	ApiKey              string            `json:"api_key,omitempty"`
	CredentialVersion   string            `json:"credential_version,omitempty"`
	Priority            int32             `json:"priority,omitempty"`
	Weight              int32             `json:"weight,omitempty"`
	QuotaGroupId        string            `json:"quota_group_id,omitempty"`
	MaxConcurrency      int32             `json:"max_concurrency,omitempty"`
	RpmLimit            int32             `json:"rpm_limit,omitempty"`
	ExtraHeaders        map[string]string `json:"extra_headers,omitempty"`
	AllowPrivateNetwork bool              `json:"allow_private_network,omitempty"`
	SupportsStreaming   bool              `json:"supports_streaming,omitempty"`
	PurchaseRevision    string            `json:"purchase_revision,omitempty"`
	UpstreamProvider    *string           `json:"upstream_provider,omitempty"`
	TextDriver          *string           `json:"text_driver,omitempty"`
	AuthorizedAttemptId *string           `json:"authorized_attempt_id,omitempty"`
}

func (c *GatewayCandidateChannel) GetChannelId() string {
	if c == nil {
		return ""
	}
	return c.ChannelId
}

func (c *GatewayCandidateChannel) GetCredentialVersion() string {
	if c == nil {
		return ""
	}
	return c.CredentialVersion
}

func (c *GatewayCandidateChannel) GetTextDriver() string {
	if c == nil || c.TextDriver == nil {
		return ""
	}
	return *c.TextDriver
}

func (c *GatewayCandidateChannel) GetAuthorizedAttemptId() string {
	if c == nil || c.AuthorizedAttemptId == nil {
		return ""
	}
	return *c.AuthorizedAttemptId
}

func (c *GatewayCandidateChannel) GetUpstreamProvider() string {
	if c == nil || c.UpstreamProvider == nil {
		return ""
	}
	return *c.UpstreamProvider
}

func (c *GatewayCandidateChannel) GetApiKey() string {
	if c == nil {
		return ""
	}
	return c.ApiKey
}

func (c *GatewayCandidateChannel) GetBaseUrl() string {
	if c == nil {
		return ""
	}
	return c.BaseUrl
}

func (c *GatewayCandidateChannel) GetProtocol() string {
	if c == nil {
		return ""
	}
	return c.Protocol
}

func (c *GatewayCandidateChannel) GetUpstreamModelId() string {
	if c == nil {
		return ""
	}
	return c.UpstreamModelId
}

func (c *GatewayCandidateChannel) GetPurchaseRevision() string {
	if c == nil {
		return ""
	}
	return c.PurchaseRevision
}

func (c *GatewayCandidateChannel) GetQuotaGroupId() string {
	if c == nil {
		return ""
	}
	return c.QuotaGroupId
}

// ResolveDispatchPlanRequest asks Go to authorize a run, freeze credits, and return approved candidates.
type ResolveDispatchPlanRequest struct {
	Identity        *Identity `json:"identity,omitempty"`
	DispatchId      string    `json:"dispatch_id,omitempty"`
	RequestId       string    `json:"request_id,omitempty"`
	IdempotencyKey  string    `json:"idempotency_key,omitempty"`
	InputHash       string    `json:"input_hash,omitempty"`
	ModelKey        string    `json:"model_key,omitempty"`
	Capability      string    `json:"capability,omitempty"`
	RunId           string    `json:"run_id,omitempty"`
	MaxOutputTokens int64     `json:"max_output_tokens,omitempty"`
	InputBytes      *int64    `json:"input_bytes,omitempty"`
	UsesTools       *bool     `json:"uses_tools,omitempty"`
	Stream          *bool     `json:"stream,omitempty"`
	HasMedia        *bool     `json:"has_media,omitempty"`
}

func (r *ResolveDispatchPlanRequest) GetIdentity() *Identity {
	if r == nil {
		return nil
	}
	return r.Identity
}

func (r *ResolveDispatchPlanRequest) GetDispatchId() string {
	if r == nil {
		return ""
	}
	return r.DispatchId
}

func (r *ResolveDispatchPlanRequest) GetIdempotencyKey() string {
	if r == nil {
		return ""
	}
	return r.IdempotencyKey
}

func (r *ResolveDispatchPlanRequest) GetInputHash() string {
	if r == nil {
		return ""
	}
	return r.InputHash
}

func (r *ResolveDispatchPlanRequest) GetModelKey() string {
	if r == nil {
		return ""
	}
	return r.ModelKey
}

func (r *ResolveDispatchPlanRequest) GetCapability() string {
	if r == nil {
		return ""
	}
	return r.Capability
}

func (r *ResolveDispatchPlanRequest) GetRunId() string {
	if r == nil {
		return ""
	}
	return r.RunId
}

func (r *ResolveDispatchPlanRequest) GetMaxOutputTokens() int64 {
	if r == nil {
		return 0
	}
	return r.MaxOutputTokens
}

func (r *ResolveDispatchPlanRequest) GetInputBytes() int64 {
	if r == nil || r.InputBytes == nil {
		return 0
	}
	return *r.InputBytes
}

func (r *ResolveDispatchPlanRequest) GetUsesTools() bool {
	if r == nil || r.UsesTools == nil {
		return false
	}
	return *r.UsesTools
}

func (r *ResolveDispatchPlanRequest) GetStream() bool {
	if r == nil || r.Stream == nil {
		return false
	}
	return *r.Stream
}

func (r *ResolveDispatchPlanRequest) GetHasMedia() bool {
	if r == nil || r.HasMedia == nil {
		return false
	}
	return *r.HasMedia
}

// ResolveDispatchPlanResponse returns the frozen hold and approved candidate channel pool.
type ResolveDispatchPlanResponse struct {
	ModelReleaseId       string                     `json:"model_release_id"`
	FreezeId             string                     `json:"freeze_id"`
	Candidates           []*GatewayCandidateChannel `json:"candidates"`
	DeadlineMs           int64                      `json:"deadline_ms,omitempty"`
	EmbeddingDimensions  int32                      `json:"embedding_dimensions,omitempty"`
	MaxInputTokens       int64                      `json:"max_input_tokens,omitempty"`
	EmbeddingInstruction string                     `json:"embedding_instruction,omitempty"`
	MaxOutputTokens      int64                      `json:"max_output_tokens,omitempty"`
}

// GatewayNormalizedUsage carries normalized provider token usage.
type GatewayNormalizedUsage struct {
	InputTokens       int64  `json:"input_tokens"`
	CachedInputTokens int64  `json:"cached_input_tokens"`
	CacheWriteTokens  int64  `json:"cache_write_tokens"`
	OutputTokens      int64  `json:"output_tokens"`
	ReasoningTokens   int64  `json:"reasoning_tokens"`
	TotalTokens       int64  `json:"total_tokens"`
	Source            string `json:"source"`
}

func (u *GatewayNormalizedUsage) GetInputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.InputTokens
}

func (u *GatewayNormalizedUsage) GetCachedInputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.CachedInputTokens
}

func (u *GatewayNormalizedUsage) GetCacheWriteTokens() int64 {
	if u == nil {
		return 0
	}
	return u.CacheWriteTokens
}

func (u *GatewayNormalizedUsage) GetOutputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.OutputTokens
}

func (u *GatewayNormalizedUsage) GetReasoningTokens() int64 {
	if u == nil {
		return 0
	}
	return u.ReasoningTokens
}

func (u *GatewayNormalizedUsage) GetTotalTokens() int64 {
	if u == nil {
		return 0
	}
	return u.TotalTokens
}

func (u *GatewayNormalizedUsage) GetSource() string {
	if u == nil {
		return ""
	}
	return u.Source
}

// SettleDispatchRequest reports a terminal dispatch outcome to Go for idempotent settlement.
type SettleDispatchRequest struct {
	Identity          *Identity               `json:"identity,omitempty"`
	DispatchId        string                  `json:"dispatch_id,omitempty"`
	AttemptId         string                  `json:"attempt_id,omitempty"`
	FreezeId          string                  `json:"freeze_id,omitempty"`
	ChannelId         string                  `json:"channel_id,omitempty"`
	CredentialVersion string                  `json:"credential_version,omitempty"`
	ProviderRequestId string                  `json:"provider_request_id,omitempty"`
	Status            string                  `json:"status,omitempty"`
	FinishReason      string                  `json:"finish_reason,omitempty"`
	ErrorCode         string                  `json:"error_code,omitempty"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJson      json.RawMessage         `json:"raw_usage,omitempty"`
	PurchaseRevision  string                  `json:"purchase_revision,omitempty"`
	RunId             *string                 `json:"run_id,omitempty"`
}

func (r *SettleDispatchRequest) GetIdentity() *Identity {
	if r == nil {
		return nil
	}
	return r.Identity
}

func (r *SettleDispatchRequest) GetDispatchId() string {
	if r == nil {
		return ""
	}
	return r.DispatchId
}

func (r *SettleDispatchRequest) GetAttemptId() string {
	if r == nil {
		return ""
	}
	return r.AttemptId
}

func (r *SettleDispatchRequest) GetFreezeId() string {
	if r == nil {
		return ""
	}
	return r.FreezeId
}

func (r *SettleDispatchRequest) GetChannelId() string {
	if r == nil {
		return ""
	}
	return r.ChannelId
}

func (r *SettleDispatchRequest) GetCredentialVersion() string {
	if r == nil {
		return ""
	}
	return r.CredentialVersion
}

func (r *SettleDispatchRequest) GetProviderRequestId() string {
	if r == nil {
		return ""
	}
	return r.ProviderRequestId
}

func (r *SettleDispatchRequest) GetStatus() string {
	if r == nil {
		return ""
	}
	return r.Status
}

func (r *SettleDispatchRequest) GetFinishReason() string {
	if r == nil {
		return ""
	}
	return r.FinishReason
}

func (r *SettleDispatchRequest) GetErrorCode() string {
	if r == nil {
		return ""
	}
	return r.ErrorCode
}

func (r *SettleDispatchRequest) GetUsage() *GatewayNormalizedUsage {
	if r == nil {
		return nil
	}
	return r.Usage
}

func (r *SettleDispatchRequest) GetRawUsageJson() []byte {
	if r == nil {
		return nil
	}
	return r.RawUsageJson
}

func (r *SettleDispatchRequest) GetPurchaseRevision() string {
	if r == nil {
		return ""
	}
	return r.PurchaseRevision
}

func (r *SettleDispatchRequest) GetRunId() string {
	if r == nil || r.RunId == nil {
		return ""
	}
	return *r.RunId
}

// SettleDispatchResponse is Go's authoritative settlement reply.
type SettleDispatchResponse struct {
	SettlementStatus string `json:"settlement_status"`
	ReceiptId        string `json:"receipt_id"`
}

// GatewayToolDefinition defines one model-callable tool schema.
type GatewayToolDefinition struct {
	Name            string `json:"name"`
	Description     string `json:"description,omitempty"`
	InputSchemaJson []byte `json:"input_schema_json,omitempty"`
}

// GatewayToolCall represents a model-emitted tool invocation.
type GatewayToolCall struct {
	ToolCallId string `json:"tool_call_id"`
	ToolName   string `json:"tool_name"`
	InputJson  []byte `json:"input_json,omitempty"`
}

func (c *GatewayToolCall) GetToolCallId() string {
	if c == nil {
		return ""
	}
	return c.ToolCallId
}

func (c *GatewayToolCall) GetToolName() string {
	if c == nil {
		return ""
	}
	return c.ToolName
}

func (c *GatewayToolCall) GetInputJson() []byte {
	if c == nil {
		return nil
	}
	return c.InputJson
}

// GatewayTextRequest invokes synchronous or streaming text generation on Agent.
type GatewayTextRequest struct {
	Identity              *Identity                  `json:"identity,omitempty"`
	RequestId             string                     `json:"request_id,omitempty"`
	IdempotencyKey        string                     `json:"idempotency_key,omitempty"`
	ModelKey              string                     `json:"model_key,omitempty"`
	RunId                 string                     `json:"run_id,omitempty"`
	SessionId             string                     `json:"session_id,omitempty"`
	SystemPrompt          string                     `json:"system_prompt,omitempty"`
	MessagesJson          []byte                     `json:"messages_json,omitempty"`
	Tools                 []*GatewayToolDefinition   `json:"tools,omitempty"`
	MaxOutputTokens       int32                      `json:"max_output_tokens,omitempty"`
	Temperature           *float64                   `json:"temperature,omitempty"`
	ReasoningEffort       string                     `json:"reasoning_effort,omitempty"`
	ReasoningBudgetTokens int32                      `json:"reasoning_budget_tokens,omitempty"`
	TimeoutMs             int64                      `json:"timeout_ms,omitempty"`
	ModelReleaseId        string                     `json:"model_release_id,omitempty"`
	FreezeId              string                     `json:"freeze_id,omitempty"`
	Candidates            []*GatewayCandidateChannel `json:"candidates,omitempty"`
	TopP                  *float64                   `json:"top_p,omitempty"`
	FrequencyPenalty      *float64                   `json:"frequency_penalty,omitempty"`
	PresencePenalty       *float64                   `json:"presence_penalty,omitempty"`
	Seed                  *int64                     `json:"seed,omitempty"`
	StopSequences         []string                   `json:"stop_sequences,omitempty"`
	ToolChoice            *string                    `json:"tool_choice,omitempty"`
	ToolName              *string                    `json:"tool_name,omitempty"`
	ParallelToolCalls     *bool                      `json:"parallel_tool_calls,omitempty"`
}

func (r *GatewayTextRequest) GetSystemPrompt() string {
	if r == nil {
		return ""
	}
	return r.SystemPrompt
}

func (r *GatewayTextRequest) GetTopP() float64 {
	if r == nil || r.TopP == nil {
		return 0
	}
	return *r.TopP
}

func (r *GatewayTextRequest) GetToolChoice() string {
	if r == nil || r.ToolChoice == nil {
		return ""
	}
	return *r.ToolChoice
}

func (r *GatewayTextRequest) GetToolName() string {
	if r == nil || r.ToolName == nil {
		return ""
	}
	return *r.ToolName
}

func (r *GatewayTextRequest) GetParallelToolCalls() bool {
	if r == nil || r.ParallelToolCalls == nil {
		return false
	}
	return *r.ParallelToolCalls
}

func (r *GatewayTextRequest) GetStopSequences() []string {
	if r == nil {
		return nil
	}
	return r.StopSequences
}

func (r *GatewayTextRequest) GetCandidates() []*GatewayCandidateChannel {
	if r == nil {
		return nil
	}
	return r.Candidates
}

func (r *GatewayTextRequest) GetRequestId() string {
	if r == nil {
		return ""
	}
	return r.RequestId
}

func (r *GatewayTextRequest) GetIdempotencyKey() string {
	if r == nil {
		return ""
	}
	return r.IdempotencyKey
}

func (r *GatewayTextRequest) GetModelKey() string {
	if r == nil {
		return ""
	}
	return r.ModelKey
}

func (r *GatewayTextRequest) GetFreezeId() string {
	if r == nil {
		return ""
	}
	return r.FreezeId
}

func (r *GatewayTextRequest) GetMessagesJson() []byte {
	if r == nil {
		return nil
	}
	return r.MessagesJson
}

// GatewayTextResponse returns a completed non-streaming text generation result.
type GatewayTextResponse struct {
	DispatchId        string                  `json:"dispatch_id"`
	AttemptId         string                  `json:"attempt_id"`
	ProviderRequestId string                  `json:"provider_request_id"`
	Text              string                  `json:"text"`
	Reasoning         string                  `json:"reasoning"`
	ToolCalls         []*GatewayToolCall      `json:"tool_calls,omitempty"`
	FinishReason      string                  `json:"finish_reason"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJson      []byte                  `json:"raw_usage_json,omitempty"`
	SettlementStatus  string                  `json:"settlement_status"`
}

func (r *GatewayTextResponse) GetDispatchId() string        { return r.DispatchId }
func (r *GatewayTextResponse) GetAttemptId() string         { return r.AttemptId }
func (r *GatewayTextResponse) GetProviderRequestId() string { return r.ProviderRequestId }
func (r *GatewayTextResponse) GetText() string              { return r.Text }
func (r *GatewayTextResponse) GetReasoning() string         { return r.Reasoning }
func (r *GatewayTextResponse) GetToolCalls() []*GatewayToolCall {
	if r == nil {
		return nil
	}
	return r.ToolCalls
}
func (r *GatewayTextResponse) GetFinishReason() string           { return r.FinishReason }
func (r *GatewayTextResponse) GetUsage() *GatewayNormalizedUsage { return r.Usage }
func (r *GatewayTextResponse) GetRawUsageJson() []byte           { return r.RawUsageJson }

// GatewayStreamFrame carries one SSE frame from Agent's streaming text endpoint.
type GatewayStreamFrame struct {
	DispatchId        string                  `json:"dispatch_id"`
	AttemptId         string                  `json:"attempt_id"`
	FrameType         string                  `json:"frame_type"`
	TextDelta         string                  `json:"text_delta"`
	ReasoningDelta    string                  `json:"reasoning_delta"`
	ToolCall          *GatewayToolCall        `json:"tool_call,omitempty"`
	FinishReason      string                  `json:"finish_reason"`
	ProviderRequestId string                  `json:"provider_request_id"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJson      []byte                  `json:"raw_usage_json,omitempty"`
	ErrorCode         string                  `json:"error_code"`
	ErrorMessage      string                  `json:"error_message"`
	SettlementStatus  string                  `json:"settlement_status"`
}

func (f *GatewayStreamFrame) GetDispatchId() string             { return f.DispatchId }
func (f *GatewayStreamFrame) GetAttemptId() string              { return f.AttemptId }
func (f *GatewayStreamFrame) GetFrameType() string              { return f.FrameType }
func (f *GatewayStreamFrame) GetTextDelta() string              { return f.TextDelta }
func (f *GatewayStreamFrame) GetReasoningDelta() string         { return f.ReasoningDelta }
func (f *GatewayStreamFrame) GetToolCall() *GatewayToolCall     { return f.ToolCall }
func (f *GatewayStreamFrame) GetFinishReason() string           { return f.FinishReason }
func (f *GatewayStreamFrame) GetProviderRequestId() string      { return f.ProviderRequestId }
func (f *GatewayStreamFrame) GetUsage() *GatewayNormalizedUsage { return f.Usage }
func (f *GatewayStreamFrame) GetRawUsageJson() []byte           { return f.RawUsageJson }
func (f *GatewayStreamFrame) GetErrorCode() string              { return f.ErrorCode }
func (f *GatewayStreamFrame) GetErrorMessage() string           { return f.ErrorMessage }

// GatewayEmbeddingRequest invokes vector embedding generation on Agent.
type GatewayEmbeddingRequest struct {
	Identity             *Identity                  `json:"identity,omitempty"`
	RequestId            string                     `json:"request_id,omitempty"`
	IdempotencyKey       string                     `json:"idempotency_key,omitempty"`
	ModelKey             string                     `json:"model_key,omitempty"`
	Values               []string                   `json:"values,omitempty"`
	TimeoutMs            int64                      `json:"timeout_ms,omitempty"`
	ModelReleaseId       string                     `json:"model_release_id,omitempty"`
	FreezeId             string                     `json:"freeze_id,omitempty"`
	Candidates           []*GatewayCandidateChannel `json:"candidates,omitempty"`
	EmbeddingDimensions  *int32                     `json:"embedding_dimensions,omitempty"`
	MaxInputTokens       *int32                     `json:"max_input_tokens,omitempty"`
	EmbeddingInstruction *string                    `json:"embedding_instruction,omitempty"`
}

func (r *GatewayEmbeddingRequest) GetEmbeddingDimensions() int32 {
	if r == nil || r.EmbeddingDimensions == nil {
		return 0
	}
	return *r.EmbeddingDimensions
}

func (r *GatewayEmbeddingRequest) GetMaxInputTokens() int32 {
	if r == nil || r.MaxInputTokens == nil {
		return 0
	}
	return *r.MaxInputTokens
}

func (r *GatewayEmbeddingRequest) GetEmbeddingInstruction() string {
	if r == nil || r.EmbeddingInstruction == nil {
		return ""
	}
	return *r.EmbeddingInstruction
}

func (r *GatewayEmbeddingRequest) GetValues() []string {
	if r == nil {
		return nil
	}
	return r.Values
}

func (r *GatewayEmbeddingRequest) GetCandidates() []*GatewayCandidateChannel {
	if r == nil {
		return nil
	}
	return r.Candidates
}

// GatewayEmbeddingVector wraps one returned embedding vector.
type GatewayEmbeddingVector struct {
	Values []float64 `json:"values"`
}

func (v *GatewayEmbeddingVector) GetValues() []float64 {
	if v == nil {
		return nil
	}
	return v.Values
}

// GatewayEmbeddingResponse returns embedding vectors and usage.
type GatewayEmbeddingResponse struct {
	DispatchId        string                    `json:"dispatch_id"`
	AttemptId         string                    `json:"attempt_id"`
	ProviderRequestId string                    `json:"provider_request_id"`
	Embeddings        []*GatewayEmbeddingVector `json:"embeddings"`
	Usage             *GatewayNormalizedUsage   `json:"usage,omitempty"`
	SettlementStatus  string                    `json:"settlement_status"`
}

func (r *GatewayEmbeddingResponse) GetEmbeddings() []*GatewayEmbeddingVector {
	if r == nil {
		return nil
	}
	return r.Embeddings
}
func (r *GatewayEmbeddingResponse) GetProviderRequestId() string      { return r.ProviderRequestId }
func (r *GatewayEmbeddingResponse) GetUsage() *GatewayNormalizedUsage { return r.Usage }

// GatewayMediaDispatch binds a Go-admitted media purchase across submit & poll.
type GatewayMediaDispatch struct {
	Identity       *Identity `json:"identity,omitempty"`
	RequestId      string    `json:"request_id,omitempty"`
	AttemptId      string    `json:"attempt_id,omitempty"`
	ModelReleaseId string    `json:"model_release_id,omitempty"`
	ModelKey       string    `json:"model_key,omitempty"`
}

// GatewayMediaRequest delegates one validated media call to Agent.
type GatewayMediaRequest struct {
	Adapter    string                   `json:"adapter,omitempty"`
	BaseUrl    string                   `json:"base_url,omitempty"`
	ApiKey     string                   `json:"api_key,omitempty"`
	Payload    []byte                   `json:"payload,omitempty"`
	TimeoutMs  uint32                   `json:"timeout_ms,omitempty"`
	Operation  string                   `json:"operation,omitempty"`
	ModelId    string                   `json:"model_id,omitempty"`
	TaskId     string                   `json:"task_id,omitempty"`
	RequestId  string                   `json:"request_id,omitempty"`
	Channel    *GatewayCandidateChannel `json:"channel,omitempty"`
	NativePath *string                  `json:"native_path,omitempty"`
	Dispatch   *GatewayMediaDispatch    `json:"dispatch,omitempty"`
}

// GatewayMediaChunk holds the reassembled native provider media receipt.
type GatewayMediaChunk struct {
	Data        []byte  `json:"data,omitempty"`
	RequestId   string  `json:"request_id,omitempty"`
	HttpStatus  uint32  `json:"http_status,omitempty"`
	ContentType string  `json:"content_type,omitempty"`
	DispatchId  *string `json:"dispatch_id,omitempty"`
	AttemptId   *string `json:"attempt_id,omitempty"`
}

func (c *GatewayMediaChunk) GetDispatchId() string {
	if c == nil || c.DispatchId == nil {
		return ""
	}
	return *c.DispatchId
}

func (c *GatewayMediaChunk) GetAttemptId() string {
	if c == nil || c.AttemptId == nil {
		return ""
	}
	return *c.AttemptId
}

// AcknowledgeSettlementRequest confirms a committed Go debit/release to Agent.
type AcknowledgeSettlementRequest struct {
	ReleasedBeforeSend bool   `json:"released_before_send,omitempty"`
	ProviderFailed     *bool  `json:"provider_failed,omitempty"`
	DispatchId         string `json:"dispatch_id,omitempty"`
	AttemptId          string `json:"attempt_id,omitempty"`
	RequestId          string `json:"request_id,omitempty"`
	ScopeId            string `json:"scope_id,omitempty"`
	ModelReleaseId     string `json:"model_release_id,omitempty"`
	ProviderRequestId  string `json:"provider_request_id,omitempty"`
}

func (r *AcknowledgeSettlementRequest) GetProviderFailed() bool {
	if r == nil || r.ProviderFailed == nil {
		return false
	}
	return *r.ProviderFailed
}

// DirectCreationAction identifies the ordinary creation form action.
type DirectCreationAction int32

const (
	DirectCreationAction_DIRECT_CREATION_ACTION_UNSPECIFIED   DirectCreationAction = 0
	DirectCreationAction_DIRECT_CREATION_ACTION_QUOTE         DirectCreationAction = 1
	DirectCreationAction_DIRECT_CREATION_ACTION_CONFIRM       DirectCreationAction = 2
	DirectCreationAction_DIRECT_CREATION_ACTION_BATCH_QUOTE   DirectCreationAction = 3
	DirectCreationAction_DIRECT_CREATION_ACTION_BATCH_CONFIRM DirectCreationAction = 4
)

// DirectCreationActor carries the authenticated browser principal for direct creation.
type DirectCreationActor struct {
	Identity        *Identity `json:"identity,omitempty"`
	SessionId       string    `json:"session_id,omitempty"`
	CredentialEpoch int64     `json:"credential_epoch,omitempty"`
	PlatformEpoch   int64     `json:"platform_epoch,omitempty"`
	PlatformRole    string    `json:"platform_role,omitempty"`
	Role            string    `json:"role,omitempty"`
}

func (a *DirectCreationActor) GetIdentity() *Identity {
	if a == nil {
		return nil
	}
	return a.Identity
}
func (a *DirectCreationActor) GetSessionId() string      { return a.SessionId }
func (a *DirectCreationActor) GetCredentialEpoch() int64 { return a.CredentialEpoch }
func (a *DirectCreationActor) GetPlatformEpoch() int64   { return a.PlatformEpoch }
func (a *DirectCreationActor) GetPlatformRole() string   { return a.PlatformRole }
func (a *DirectCreationActor) GetRole() string           { return a.Role }

// DirectCreationRequest submits an ordinary creation form command.
type DirectCreationRequest struct {
	Action               DirectCreationAction `json:"action"`
	Actor                *DirectCreationActor `json:"actor,omitempty"`
	IdempotencyKey       string               `json:"idempotency_key,omitempty"`
	OperationId          string               `json:"operation_id,omitempty"`
	ExcludedOperationIds []string             `json:"excluded_operation_ids,omitempty"`
	QuoteItemsJson       json.RawMessage      `json:"quote_items_json,omitempty"`
}

func (r *DirectCreationRequest) GetAction() DirectCreationAction { return r.Action }
func (r *DirectCreationRequest) GetActor() *DirectCreationActor  { return r.Actor }
func (r *DirectCreationRequest) GetIdempotencyKey() string       { return r.IdempotencyKey }
func (r *DirectCreationRequest) GetOperationId() string          { return r.OperationId }
func (r *DirectCreationRequest) GetExcludedOperationIds() []string {
	if r == nil {
		return nil
	}
	return r.ExcludedOperationIds
}
func (r *DirectCreationRequest) GetQuoteItemsJson() []byte {
	if r == nil {
		return nil
	}
	return r.QuoteItemsJson
}

// DirectCreationResponse carries the Go-validated HTTP status & JSON payload back through Agent.
type DirectCreationResponse struct {
	StatusCode  int32           `json:"status_code"`
	ProblemCode string          `json:"problem_code,omitempty"`
	PayloadJson json.RawMessage `json:"payload_json,omitempty"`
}

func (r *DirectCreationResponse) GetStatusCode() int32 {
	if r == nil {
		return 0
	}
	return r.StatusCode
}

// ProjectSkillEntry represents one published or disabled skill returned to Agent.
type ProjectSkillEntry struct {
	SkillId      string            `json:"skill_id,omitempty"`
	Name         string            `json:"name"`
	Title        string            `json:"title,omitempty"`
	Description  string            `json:"description,omitempty"`
	Version      string            `json:"version,omitempty"`
	ResourceHash string            `json:"resource_hash,omitempty"`
	SourceKind   string            `json:"source_kind,omitempty"`
	Enabled      bool              `json:"enabled"`
	MetadataJson json.RawMessage   `json:"metadata_json,omitempty"`
	Body         string            `json:"body,omitempty"`
	Resources    map[string][]byte `json:"resources,omitempty"`
}

// ListProjectSkillsResponse wraps published skills for Agent dynamic skill loading.
type ListProjectSkillsResponse struct {
	Skills []ProjectSkillEntry `json:"skills"`
}

// GatewaySelectionRequest & GatewaySelectionResponse are kept strictly for
// lightweight stateless channel availability hints if needed during migration.
type GatewaySelectionRequest struct {
	Candidates []*GatewayCandidateChannel `json:"candidates"`
}

type GatewaySelectionResponse struct {
	ChannelId string `json:"channel_id"`
}

func (r *GatewaySelectionResponse) GetChannelId() string {
	if r == nil {
		return ""
	}
	return r.ChannelId
}

// SubmitRunInputRequest / Response and RunInteraction types are plain JSON DTOs.
type SubmitRunInputResponse struct {
	StatusCode int32  `json:"status_code"`
	ErrorCode  string `json:"error_code,omitempty"`
	RunId      string `json:"run_id,omitempty"`
	RequestId  string `json:"request_id,omitempty"`
	Attempt    string `json:"attempt,omitempty"`
	Sequence   int64  `json:"sequence,omitempty"`
}

type InteractionStep struct {
	StepId  string `json:"step_id"`
	Title   string `json:"title"`
	CanOmit bool   `json:"can_omit"`
}

type RunInteraction struct {
	Id               string            `json:"id"`
	RunId            string            `json:"run_id"`
	Kind             string            `json:"kind"`
	Status           string            `json:"status"`
	Title            string            `json:"title"`
	AllowedActions   []string          `json:"allowed_actions"`
	ExpiresAt        string            `json:"expires_at,omitempty"`
	Steps            []InteractionStep `json:"steps,omitempty"`
	ResolutionAction string            `json:"resolution_action,omitempty"`
	DecisionId       string            `json:"decision_id,omitempty"`
}

type RunInteractionResponse struct {
	StatusCode  int32           `json:"status_code"`
	ErrorCode   string          `json:"error_code,omitempty"`
	Interaction *RunInteraction `json:"interaction,omitempty"`
}

// BuiltinSkill represents one builtin skill descriptor returned by Agent.
type BuiltinSkill struct {
	Name            string   `json:"name"`
	Title           string   `json:"title"`
	Description     string   `json:"description"`
	Digest          string   `json:"digest"`
	Version         string   `json:"version"`
	PreviewImage    string   `json:"preview_image"`
	GenerationKind  string   `json:"generation_kind"`
	Scope           string   `json:"scope"`
	DeliveryKind    string   `json:"delivery_kind"`
	Entries         []string `json:"entries"`
	Role            string   `json:"role"`
	ReasoningEffort string   `json:"reasoning_effort"`
	SourceKind      string   `json:"source_kind"`
	DeliveryKinds   []string `json:"delivery_kinds"`
	FlowEligible    bool     `json:"flow_eligible"`
	DeliveryCount   uint32   `json:"delivery_count"`
	DeliveryShape   string   `json:"delivery_shape"`
	RequiredInput   string   `json:"required_input"`
}
