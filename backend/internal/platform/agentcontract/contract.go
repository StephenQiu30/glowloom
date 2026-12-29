// Package contract defines the plain HTTP+JSON wire contracts exchanged
// between the Go backend monolith and the standalone Agent runtime.
package contract

import "encoding/json"

// Identity identifies the caller, org, scope, and project for an Agent or AI Gateway request.
type Identity struct {
	ActorID   string `json:"actor_id,omitempty"`
	OrgID     string `json:"org_id,omitempty"`
	ScopeID   string `json:"scope_id,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
}

// GetActorID returns the actor_id field of Identity.
func (i *Identity) GetActorID() string {
	if i == nil {
		return ""
	}
	return i.ActorID
}

// GetOrgID returns the org_id field of Identity.
func (i *Identity) GetOrgID() string {
	if i == nil {
		return ""
	}
	return i.OrgID
}

// GetScopeID returns the scope_id field of Identity.
func (i *Identity) GetScopeID() string {
	if i == nil {
		return ""
	}
	return i.ScopeID
}

// GetProjectID returns the project_id field of Identity.
func (i *Identity) GetProjectID() string {
	if i == nil {
		return ""
	}
	return i.ProjectID
}

// GatewayCandidateChannel carries one authorized upstream route + credential candidate.
type GatewayCandidateChannel struct {
	PurchaseVersionID   string            `json:"purchase_version_id,omitempty"`
	MemberReleaseID     string            `json:"member_release_id,omitempty"`
	ChannelID           string            `json:"channel_id,omitempty"`
	RouteID             string            `json:"route_id,omitempty"`
	CredentialID        string            `json:"credential_id,omitempty"`
	ProviderID          string            `json:"provider_id,omitempty"`
	Protocol            string            `json:"protocol,omitempty"`
	BaseURL             string            `json:"base_url,omitempty"`
	UpstreamModelID     string            `json:"upstream_model_id,omitempty"`
	APIKey              string            `json:"api_key,omitempty"`
	CredentialVersion   string            `json:"credential_version,omitempty"`
	Priority            int32             `json:"priority,omitempty"`
	Weight              int32             `json:"weight,omitempty"`
	QuotaGroupID        string            `json:"quota_group_id,omitempty"`
	MaxConcurrency      int32             `json:"max_concurrency,omitempty"`
	RpmLimit            int32             `json:"rpm_limit,omitempty"`
	ExtraHeaders        map[string]string `json:"extra_headers,omitempty"`
	AllowPrivateNetwork bool              `json:"allow_private_network,omitempty"`
	SupportsStreaming   bool              `json:"supports_streaming,omitempty"`
	PurchaseRevision    string            `json:"purchase_revision,omitempty"`
	TextDriver          *string           `json:"text_driver,omitempty"`
	AuthorizedAttemptID *string           `json:"authorized_attempt_id,omitempty"`
}

// GetChannelID returns the channel_id field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetChannelID() string {
	if c == nil {
		return ""
	}
	return c.ChannelID
}

// GetCredentialVersion returns the credential_version field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetCredentialVersion() string {
	if c == nil {
		return ""
	}
	return c.CredentialVersion
}

// GetTextDriver returns the text_driver field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetTextDriver() string {
	if c == nil || c.TextDriver == nil {
		return ""
	}
	return *c.TextDriver
}

// GetAuthorizedAttemptID returns the authorized_attempt_id field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetAuthorizedAttemptID() string {
	if c == nil || c.AuthorizedAttemptID == nil {
		return ""
	}
	return *c.AuthorizedAttemptID
}

// GetAPIKey returns the api_key field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetAPIKey() string {
	if c == nil {
		return ""
	}
	return c.APIKey
}

// GetBaseURL returns the base_url field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetBaseURL() string {
	if c == nil {
		return ""
	}
	return c.BaseURL
}

// GetProtocol returns the protocol field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetProtocol() string {
	if c == nil {
		return ""
	}
	return c.Protocol
}

// GetUpstreamModelID returns the upstream_model_id field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetUpstreamModelID() string {
	if c == nil {
		return ""
	}
	return c.UpstreamModelID
}

// GetPurchaseRevision returns the purchase_revision field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetPurchaseRevision() string {
	if c == nil {
		return ""
	}
	return c.PurchaseRevision
}

// GetQuotaGroupID returns the quota_group_id field of GatewayCandidateChannel.
func (c *GatewayCandidateChannel) GetQuotaGroupID() string {
	if c == nil {
		return ""
	}
	return c.QuotaGroupID
}

// ResolveDispatchPlanRequest asks Go to authorize a run, freeze credits, and return approved candidates.
type ResolveDispatchPlanRequest struct {
	ProtocolVersion int       `json:"protocol_version,omitempty"`
	Identity        *Identity `json:"identity,omitempty"`
	DispatchID      string    `json:"dispatch_id,omitempty"`
	RequestID       string    `json:"request_id,omitempty"`
	IdempotencyKey  string    `json:"idempotency_key,omitempty"`
	InputHash       string    `json:"input_hash,omitempty"`
	ModelKey        string    `json:"model_key,omitempty"`
	Capability      string    `json:"capability,omitempty"`
	RunID           string    `json:"run_id,omitempty"`
	MaxOutputTokens int64     `json:"max_output_tokens,omitempty"`
	InputBytes      *int64    `json:"input_bytes,omitempty"`
	UsesTools       *bool     `json:"uses_tools,omitempty"`
	Stream          *bool     `json:"stream,omitempty"`
	HasMedia        *bool     `json:"has_media,omitempty"`
}

// GetIdentity returns the identity field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetIdentity() *Identity {
	if r == nil {
		return nil
	}
	return r.Identity
}

// GetDispatchID returns the dispatch_id field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetDispatchID() string {
	if r == nil {
		return ""
	}
	return r.DispatchID
}

// GetIdempotencyKey returns the idempotency_key field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetIdempotencyKey() string {
	if r == nil {
		return ""
	}
	return r.IdempotencyKey
}

// GetInputHash returns the input_hash field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetInputHash() string {
	if r == nil {
		return ""
	}
	return r.InputHash
}

// GetModelKey returns the model_key field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetModelKey() string {
	if r == nil {
		return ""
	}
	return r.ModelKey
}

// GetCapability returns the capability field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetCapability() string {
	if r == nil {
		return ""
	}
	return r.Capability
}

// GetRunID returns the run_id field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetRunID() string {
	if r == nil {
		return ""
	}
	return r.RunID
}

// GetMaxOutputTokens returns the max_output_tokens field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetMaxOutputTokens() int64 {
	if r == nil {
		return 0
	}
	return r.MaxOutputTokens
}

// GetInputBytes returns the input_bytes field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetInputBytes() int64 {
	if r == nil || r.InputBytes == nil {
		return 0
	}
	return *r.InputBytes
}

// GetUsesTools returns the uses_tools field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetUsesTools() bool {
	if r == nil || r.UsesTools == nil {
		return false
	}
	return *r.UsesTools
}

// GetStream returns the stream field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetStream() bool {
	if r == nil || r.Stream == nil {
		return false
	}
	return *r.Stream
}

// GetHasMedia returns the has_media field of ResolveDispatchPlanRequest.
func (r *ResolveDispatchPlanRequest) GetHasMedia() bool {
	if r == nil || r.HasMedia == nil {
		return false
	}
	return *r.HasMedia
}

// ResolveDispatchPlanResponse returns the frozen hold and approved candidate channel pool.
type ResolveDispatchPlanResponse struct {
	SnapshotHash         string                     `json:"snapshot_hash,omitempty"`
	Strategy             string                     `json:"strategy,omitempty"`
	MaxAttempts          int                        `json:"max_attempts,omitempty"`
	ModelReleaseID       string                     `json:"model_release_id"`
	FreezeID             string                     `json:"freeze_id"`
	Candidates           []*GatewayCandidateChannel `json:"candidates"`
	DeadlineMs           int64                      `json:"deadline_ms,omitempty"`
	EmbeddingDimensions  int32                      `json:"embedding_dimensions,omitempty"`
	MaxInputTokens       int64                      `json:"max_input_tokens,omitempty"`
	EmbeddingInstruction string                     `json:"embedding_instruction,omitempty"`
	MaxOutputTokens      int64                      `json:"max_output_tokens,omitempty"`
}

// AuthorizeAttemptRequest binds one selected member to one live lease.
type AuthorizeAttemptRequest struct {
	IntegrationID     string    `json:"integration_id,omitempty"`
	Identity          *Identity `json:"identity"`
	RunID             string    `json:"run_id"`
	DispatchID        string    `json:"dispatch_id"`
	SnapshotHash      string    `json:"snapshot_hash"`
	MemberReleaseID   string    `json:"member_release_id"`
	LeaseID           string    `json:"lease_id"`
	AttemptNo         int       `json:"attempt_no"`
	PreviousAttemptID string    `json:"previous_attempt_id,omitempty"`
	PreviousReason    string    `json:"previous_reason,omitempty"`
}

// AuthorizeAttemptResponse is ephemeral and must never be persisted or logged.
type AuthorizeAttemptResponse struct {
	AttemptID         string `json:"attempt_id"`
	MemberReleaseID   string `json:"member_release_id"`
	CredentialVersion string `json:"credential_version"`
	APIKey            string `json:"api_key"`
	ValidForMS        int64  `json:"valid_for_ms"`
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

// GetInputTokens returns the input_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetInputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.InputTokens
}

// GetCachedInputTokens returns the cached_input_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetCachedInputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.CachedInputTokens
}

// GetCacheWriteTokens returns the cache_write_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetCacheWriteTokens() int64 {
	if u == nil {
		return 0
	}
	return u.CacheWriteTokens
}

// GetOutputTokens returns the output_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetOutputTokens() int64 {
	if u == nil {
		return 0
	}
	return u.OutputTokens
}

// GetReasoningTokens returns the reasoning_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetReasoningTokens() int64 {
	if u == nil {
		return 0
	}
	return u.ReasoningTokens
}

// GetTotalTokens returns the total_tokens field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetTotalTokens() int64 {
	if u == nil {
		return 0
	}
	return u.TotalTokens
}

// GetSource returns the source field of GatewayNormalizedUsage.
func (u *GatewayNormalizedUsage) GetSource() string {
	if u == nil {
		return ""
	}
	return u.Source
}

// SettleDispatchRequest reports a terminal dispatch outcome to Go for idempotent settlement.
type SettleDispatchRequest struct {
	PurchaseVersionID string                  `json:"purchase_version_id,omitempty"`
	RouteID           string                  `json:"route_id,omitempty"`
	Identity          *Identity               `json:"identity,omitempty"`
	DispatchID        string                  `json:"dispatch_id,omitempty"`
	AttemptID         string                  `json:"attempt_id,omitempty"`
	FreezeID          string                  `json:"freeze_id,omitempty"`
	ChannelID         string                  `json:"channel_id,omitempty"`
	CredentialVersion string                  `json:"credential_version,omitempty"`
	ProviderRequestID string                  `json:"provider_request_id,omitempty"`
	Status            string                  `json:"status,omitempty"`
	FinishReason      string                  `json:"finish_reason,omitempty"`
	ErrorCode         string                  `json:"error_code,omitempty"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJSON      json.RawMessage         `json:"raw_usage,omitempty"`
	PurchaseRevision  string                  `json:"purchase_revision,omitempty"`
	RunID             *string                 `json:"run_id,omitempty"`
}

// GetIdentity returns the identity field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetIdentity() *Identity {
	if r == nil {
		return nil
	}
	return r.Identity
}

// GetDispatchID returns the dispatch_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetDispatchID() string {
	if r == nil {
		return ""
	}
	return r.DispatchID
}

// GetAttemptID returns the attempt_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetAttemptID() string {
	if r == nil {
		return ""
	}
	return r.AttemptID
}

// GetFreezeID returns the freeze_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetFreezeID() string {
	if r == nil {
		return ""
	}
	return r.FreezeID
}

// GetChannelID returns the channel_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetChannelID() string {
	if r == nil {
		return ""
	}
	return r.ChannelID
}

// GetCredentialVersion returns the credential_version field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetCredentialVersion() string {
	if r == nil {
		return ""
	}
	return r.CredentialVersion
}

// GetProviderRequestID returns the provider_request_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetProviderRequestID() string {
	if r == nil {
		return ""
	}
	return r.ProviderRequestID
}

// GetStatus returns the status field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetStatus() string {
	if r == nil {
		return ""
	}
	return r.Status
}

// GetFinishReason returns the finish_reason field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetFinishReason() string {
	if r == nil {
		return ""
	}
	return r.FinishReason
}

// GetErrorCode returns the error_code field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetErrorCode() string {
	if r == nil {
		return ""
	}
	return r.ErrorCode
}

// GetUsage returns the usage field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetUsage() *GatewayNormalizedUsage {
	if r == nil {
		return nil
	}
	return r.Usage
}

// GetRawUsageJSON returns the raw_usage field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetRawUsageJSON() []byte {
	if r == nil {
		return nil
	}
	return r.RawUsageJSON
}

// GetPurchaseRevision returns the purchase_revision field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetPurchaseRevision() string {
	if r == nil {
		return ""
	}
	return r.PurchaseRevision
}

// GetRunID returns the run_id field of SettleDispatchRequest.
func (r *SettleDispatchRequest) GetRunID() string {
	if r == nil || r.RunID == nil {
		return ""
	}
	return *r.RunID
}

// SettleDispatchResponse is Go's authoritative settlement reply.
type SettleDispatchResponse struct {
	SettlementStatus string `json:"settlement_status"`
	ReceiptID        string `json:"receipt_id"`
}

// GatewayToolDefinition defines one model-callable tool schema.
type GatewayToolDefinition struct {
	Name            string `json:"name"`
	Description     string `json:"description,omitempty"`
	InputSchemaJSON []byte `json:"input_schema_json,omitempty"`
}

// GatewayToolCall represents a model-emitted tool invocation.
type GatewayToolCall struct {
	ToolCallID string `json:"tool_call_id"`
	ToolName   string `json:"tool_name"`
	InputJSON  []byte `json:"input_json,omitempty"`
}

// GetToolCallID returns the tool_call_id field of GatewayToolCall.
func (c *GatewayToolCall) GetToolCallID() string {
	if c == nil {
		return ""
	}
	return c.ToolCallID
}

// GetToolName returns the tool_name field of GatewayToolCall.
func (c *GatewayToolCall) GetToolName() string {
	if c == nil {
		return ""
	}
	return c.ToolName
}

// GetInputJSON returns the input_json field of GatewayToolCall.
func (c *GatewayToolCall) GetInputJSON() []byte {
	if c == nil {
		return nil
	}
	return c.InputJSON
}

// GatewayTextRequest invokes synchronous or streaming text generation on Agent.
type GatewayTextRequest struct {
	Approval              *GatewaySDKApproval        `json:"approval,omitempty"`
	Identity              *Identity                  `json:"identity,omitempty"`
	RequestID             string                     `json:"request_id,omitempty"`
	IdempotencyKey        string                     `json:"idempotency_key,omitempty"`
	ModelKey              string                     `json:"model_key,omitempty"`
	RunID                 string                     `json:"run_id,omitempty"`
	SessionID             string                     `json:"session_id,omitempty"`
	SystemPrompt          string                     `json:"system_prompt,omitempty"`
	MessagesJSON          []byte                     `json:"messages_json,omitempty"`
	Tools                 []*GatewayToolDefinition   `json:"tools,omitempty"`
	MaxOutputTokens       int32                      `json:"max_output_tokens,omitempty"`
	Temperature           *float64                   `json:"temperature,omitempty"`
	ReasoningEffort       string                     `json:"reasoning_effort,omitempty"`
	ReasoningBudgetTokens int32                      `json:"reasoning_budget_tokens,omitempty"`
	TimeoutMs             int64                      `json:"timeout_ms,omitempty"`
	ModelReleaseID        string                     `json:"model_release_id,omitempty"`
	FreezeID              string                     `json:"freeze_id,omitempty"`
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

// GetSystemPrompt returns the system_prompt field of GatewayTextRequest.
func (r *GatewayTextRequest) GetSystemPrompt() string {
	if r == nil {
		return ""
	}
	return r.SystemPrompt
}

// GetTopP returns the top_p field of GatewayTextRequest.
func (r *GatewayTextRequest) GetTopP() float64 {
	if r == nil || r.TopP == nil {
		return 0
	}
	return *r.TopP
}

// GetToolChoice returns the tool_choice field of GatewayTextRequest.
func (r *GatewayTextRequest) GetToolChoice() string {
	if r == nil || r.ToolChoice == nil {
		return ""
	}
	return *r.ToolChoice
}

// GetToolName returns the tool_name field of GatewayTextRequest.
func (r *GatewayTextRequest) GetToolName() string {
	if r == nil || r.ToolName == nil {
		return ""
	}
	return *r.ToolName
}

// GetParallelToolCalls returns the parallel_tool_calls field of GatewayTextRequest.
func (r *GatewayTextRequest) GetParallelToolCalls() bool {
	if r == nil || r.ParallelToolCalls == nil {
		return false
	}
	return *r.ParallelToolCalls
}

// GetStopSequences returns the stop_sequences field of GatewayTextRequest.
func (r *GatewayTextRequest) GetStopSequences() []string {
	if r == nil {
		return nil
	}
	return r.StopSequences
}

// GetCandidates returns the candidates field of GatewayTextRequest.
func (r *GatewayTextRequest) GetCandidates() []*GatewayCandidateChannel {
	if r == nil {
		return nil
	}
	return r.Candidates
}

// GetRequestID returns the request_id field of GatewayTextRequest.
func (r *GatewayTextRequest) GetRequestID() string {
	if r == nil {
		return ""
	}
	return r.RequestID
}

// GetIdempotencyKey returns the idempotency_key field of GatewayTextRequest.
func (r *GatewayTextRequest) GetIdempotencyKey() string {
	if r == nil {
		return ""
	}
	return r.IdempotencyKey
}

// GetModelKey returns the model_key field of GatewayTextRequest.
func (r *GatewayTextRequest) GetModelKey() string {
	if r == nil {
		return ""
	}
	return r.ModelKey
}

// GetFreezeID returns the freeze_id field of GatewayTextRequest.
func (r *GatewayTextRequest) GetFreezeID() string {
	if r == nil {
		return ""
	}
	return r.FreezeID
}

// GetMessagesJSON returns the messages_json field of GatewayTextRequest.
func (r *GatewayTextRequest) GetMessagesJSON() []byte {
	if r == nil {
		return nil
	}
	return r.MessagesJSON
}

// GatewayTextResponse returns a completed non-streaming text generation result.
type GatewayTextResponse struct {
	DispatchID        string                  `json:"dispatch_id"`
	AttemptID         string                  `json:"attempt_id"`
	ProviderRequestID string                  `json:"provider_request_id"`
	Text              string                  `json:"text"`
	Reasoning         string                  `json:"reasoning"`
	ToolCalls         []*GatewayToolCall      `json:"tool_calls,omitempty"`
	FinishReason      string                  `json:"finish_reason"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJSON      []byte                  `json:"raw_usage_json,omitempty"`
	SettlementStatus  string                  `json:"settlement_status"`
}

// GetDispatchID returns the dispatch_id field of GatewayTextResponse.
func (r *GatewayTextResponse) GetDispatchID() string { return r.DispatchID }

// GetAttemptID returns the attempt_id field of GatewayTextResponse.
func (r *GatewayTextResponse) GetAttemptID() string { return r.AttemptID }

// GetProviderRequestID returns the provider_request_id field of GatewayTextResponse.
func (r *GatewayTextResponse) GetProviderRequestID() string { return r.ProviderRequestID }

// GetText returns the text field of GatewayTextResponse.
func (r *GatewayTextResponse) GetText() string { return r.Text }

// GetReasoning returns the reasoning field of GatewayTextResponse.
func (r *GatewayTextResponse) GetReasoning() string { return r.Reasoning }

// GetToolCalls returns the tool_calls field of GatewayTextResponse.
func (r *GatewayTextResponse) GetToolCalls() []*GatewayToolCall {
	if r == nil {
		return nil
	}
	return r.ToolCalls
}

// GetFinishReason returns the finish_reason field of GatewayTextResponse.
func (r *GatewayTextResponse) GetFinishReason() string { return r.FinishReason }

// GetUsage returns the usage field of GatewayTextResponse.
func (r *GatewayTextResponse) GetUsage() *GatewayNormalizedUsage { return r.Usage }

// GetRawUsageJSON returns the raw_usage_json field of GatewayTextResponse.
func (r *GatewayTextResponse) GetRawUsageJSON() []byte { return r.RawUsageJSON }

// GatewayStreamFrame carries one SSE frame from Agent's streaming text endpoint.
type GatewayStreamFrame struct {
	DispatchID        string                  `json:"dispatch_id"`
	AttemptID         string                  `json:"attempt_id"`
	FrameType         string                  `json:"frame_type"`
	TextDelta         string                  `json:"text_delta"`
	ReasoningDelta    string                  `json:"reasoning_delta"`
	ToolCall          *GatewayToolCall        `json:"tool_call,omitempty"`
	FinishReason      string                  `json:"finish_reason"`
	ProviderRequestID string                  `json:"provider_request_id"`
	Usage             *GatewayNormalizedUsage `json:"usage,omitempty"`
	RawUsageJSON      []byte                  `json:"raw_usage_json,omitempty"`
	ErrorCode         string                  `json:"error_code"`
	ErrorMessage      string                  `json:"error_message"`
	SettlementStatus  string                  `json:"settlement_status"`
}

// GetDispatchID returns the dispatch_id field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetDispatchID() string { return f.DispatchID }

// GetAttemptID returns the attempt_id field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetAttemptID() string { return f.AttemptID }

// GetFrameType returns the frame_type field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetFrameType() string { return f.FrameType }

// GetTextDelta returns the text_delta field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetTextDelta() string { return f.TextDelta }

// GetReasoningDelta returns the reasoning_delta field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetReasoningDelta() string { return f.ReasoningDelta }

// GetToolCall returns the tool_call field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetToolCall() *GatewayToolCall { return f.ToolCall }

// GetFinishReason returns the finish_reason field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetFinishReason() string { return f.FinishReason }

// GetProviderRequestID returns the provider_request_id field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetProviderRequestID() string { return f.ProviderRequestID }

// GetUsage returns the usage field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetUsage() *GatewayNormalizedUsage { return f.Usage }

// GetRawUsageJSON returns the raw_usage_json field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetRawUsageJSON() []byte { return f.RawUsageJSON }

// GetErrorCode returns the error_code field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetErrorCode() string { return f.ErrorCode }

// GetErrorMessage returns the error_message field of GatewayStreamFrame.
func (f *GatewayStreamFrame) GetErrorMessage() string { return f.ErrorMessage }

// GatewayEmbeddingRequest invokes vector embedding generation on Agent.
type GatewayEmbeddingRequest struct {
	Identity             *Identity                  `json:"identity,omitempty"`
	RequestID            string                     `json:"request_id,omitempty"`
	IdempotencyKey       string                     `json:"idempotency_key,omitempty"`
	ModelKey             string                     `json:"model_key,omitempty"`
	Values               []string                   `json:"values,omitempty"`
	TimeoutMs            int64                      `json:"timeout_ms,omitempty"`
	ModelReleaseID       string                     `json:"model_release_id,omitempty"`
	FreezeID             string                     `json:"freeze_id,omitempty"`
	Candidates           []*GatewayCandidateChannel `json:"candidates,omitempty"`
	EmbeddingDimensions  *int32                     `json:"embedding_dimensions,omitempty"`
	MaxInputTokens       *int32                     `json:"max_input_tokens,omitempty"`
	EmbeddingInstruction *string                    `json:"embedding_instruction,omitempty"`
}

// GetEmbeddingDimensions returns the embedding_dimensions field of GatewayEmbeddingRequest.
func (r *GatewayEmbeddingRequest) GetEmbeddingDimensions() int32 {
	if r == nil || r.EmbeddingDimensions == nil {
		return 0
	}
	return *r.EmbeddingDimensions
}

// GetMaxInputTokens returns the max_input_tokens field of GatewayEmbeddingRequest.
func (r *GatewayEmbeddingRequest) GetMaxInputTokens() int32 {
	if r == nil || r.MaxInputTokens == nil {
		return 0
	}
	return *r.MaxInputTokens
}

// GetEmbeddingInstruction returns the embedding_instruction field of GatewayEmbeddingRequest.
func (r *GatewayEmbeddingRequest) GetEmbeddingInstruction() string {
	if r == nil || r.EmbeddingInstruction == nil {
		return ""
	}
	return *r.EmbeddingInstruction
}

// GetValues returns the values field of GatewayEmbeddingRequest.
func (r *GatewayEmbeddingRequest) GetValues() []string {
	if r == nil {
		return nil
	}
	return r.Values
}

// GetCandidates returns the candidates field of GatewayEmbeddingRequest.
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

// GetValues returns the values field of GatewayEmbeddingVector.
func (v *GatewayEmbeddingVector) GetValues() []float64 {
	if v == nil {
		return nil
	}
	return v.Values
}

// GatewayEmbeddingResponse returns embedding vectors and usage.
type GatewayEmbeddingResponse struct {
	DispatchID        string                    `json:"dispatch_id"`
	AttemptID         string                    `json:"attempt_id"`
	ProviderRequestID string                    `json:"provider_request_id"`
	Embeddings        []*GatewayEmbeddingVector `json:"embeddings"`
	Usage             *GatewayNormalizedUsage   `json:"usage,omitempty"`
	SettlementStatus  string                    `json:"settlement_status"`
}

// GetEmbeddings returns the embeddings field of GatewayEmbeddingResponse.
func (r *GatewayEmbeddingResponse) GetEmbeddings() []*GatewayEmbeddingVector {
	if r == nil {
		return nil
	}
	return r.Embeddings
}

// GetProviderRequestID returns the provider_request_id field of GatewayEmbeddingResponse.
func (r *GatewayEmbeddingResponse) GetProviderRequestID() string { return r.ProviderRequestID }

// GetUsage returns the usage field of GatewayEmbeddingResponse.
func (r *GatewayEmbeddingResponse) GetUsage() *GatewayNormalizedUsage { return r.Usage }

// GatewayMediaDispatch binds a Go-admitted media purchase across submit & poll.
type GatewayMediaDispatch struct {
	Identity       *Identity `json:"identity,omitempty"`
	RequestID      string    `json:"request_id,omitempty"`
	AttemptID      string    `json:"attempt_id,omitempty"`
	ModelReleaseID string    `json:"model_release_id,omitempty"`
	ModelKey       string    `json:"model_key,omitempty"`
}

// GatewayMediaRequest delegates one validated media call to Agent.
type GatewayMediaRequest struct {
	Adapter    string                   `json:"adapter,omitempty"`
	BaseURL    string                   `json:"base_url,omitempty"`
	APIKey     string                   `json:"api_key,omitempty"`
	Payload    []byte                   `json:"payload,omitempty"`
	TimeoutMs  uint32                   `json:"timeout_ms,omitempty"`
	Operation  string                   `json:"operation,omitempty"`
	ModelID    string                   `json:"model_id,omitempty"`
	TaskID     string                   `json:"task_id,omitempty"`
	RequestID  string                   `json:"request_id,omitempty"`
	Channel    *GatewayCandidateChannel `json:"channel,omitempty"`
	NativePath *string                  `json:"native_path,omitempty"`
	Dispatch   *GatewayMediaDispatch    `json:"dispatch,omitempty"`
}

// GatewayMediaChunk holds the reassembled native provider media receipt.
type GatewayMediaChunk struct {
	Data        []byte  `json:"data,omitempty"`
	RequestID   string  `json:"request_id,omitempty"`
	HTTPStatus  uint32  `json:"http_status,omitempty"`
	ContentType string  `json:"content_type,omitempty"`
	DispatchID  *string `json:"dispatch_id,omitempty"`
	AttemptID   *string `json:"attempt_id,omitempty"`
}

// GetDispatchID returns the dispatch_id field of GatewayMediaChunk.
func (c *GatewayMediaChunk) GetDispatchID() string {
	if c == nil || c.DispatchID == nil {
		return ""
	}
	return *c.DispatchID
}

// GetAttemptID returns the attempt_id field of GatewayMediaChunk.
func (c *GatewayMediaChunk) GetAttemptID() string {
	if c == nil || c.AttemptID == nil {
		return ""
	}
	return *c.AttemptID
}

// AcknowledgeSettlementRequest confirms a committed Go debit/release to Agent.
type AcknowledgeSettlementRequest struct {
	ReleasedBeforeSend bool   `json:"released_before_send,omitempty"`
	ProviderFailed     *bool  `json:"provider_failed,omitempty"`
	DispatchID         string `json:"dispatch_id,omitempty"`
	AttemptID          string `json:"attempt_id,omitempty"`
	RequestID          string `json:"request_id,omitempty"`
	ScopeID            string `json:"scope_id,omitempty"`
	ModelReleaseID     string `json:"model_release_id,omitempty"`
	ProviderRequestID  string `json:"provider_request_id,omitempty"`
}

// GetProviderFailed returns the provider_failed field of AcknowledgeSettlementRequest.
func (r *AcknowledgeSettlementRequest) GetProviderFailed() bool {
	if r == nil || r.ProviderFailed == nil {
		return false
	}
	return *r.ProviderFailed
}

// DirectCreationAction identifies the ordinary creation form action.
type DirectCreationAction int32

// Direct creation action numbers are shared with the Agent HTTP client.
const (
	DirectCreationUnspecified  DirectCreationAction = 0
	DirectCreationQuote        DirectCreationAction = 1
	DirectCreationConfirm      DirectCreationAction = 2
	DirectCreationBatchQuote   DirectCreationAction = 3
	DirectCreationBatchConfirm DirectCreationAction = 4
)

// DirectCreationActor carries the authenticated browser principal for direct creation.
type DirectCreationActor struct {
	Identity        *Identity `json:"identity,omitempty"`
	SessionID       string    `json:"session_id,omitempty"`
	CredentialEpoch int64     `json:"credential_epoch,omitempty"`
	PlatformEpoch   int64     `json:"platform_epoch,omitempty"`
	PlatformRole    string    `json:"platform_role,omitempty"`
	Role            string    `json:"role,omitempty"`
}

// GetIdentity returns the identity field of DirectCreationActor.
func (a *DirectCreationActor) GetIdentity() *Identity {
	if a == nil {
		return nil
	}
	return a.Identity
}

// GetSessionID returns the session_id field of DirectCreationActor.
func (a *DirectCreationActor) GetSessionID() string { return a.SessionID }

// GetCredentialEpoch returns the credential_epoch field of DirectCreationActor.
func (a *DirectCreationActor) GetCredentialEpoch() int64 { return a.CredentialEpoch }

// GetPlatformEpoch returns the platform_epoch field of DirectCreationActor.
func (a *DirectCreationActor) GetPlatformEpoch() int64 { return a.PlatformEpoch }

// GetPlatformRole returns the platform_role field of DirectCreationActor.
func (a *DirectCreationActor) GetPlatformRole() string { return a.PlatformRole }

// GetRole returns the role field of DirectCreationActor.
func (a *DirectCreationActor) GetRole() string { return a.Role }

// DirectCreationRequest submits an ordinary creation form command.
type DirectCreationRequest struct {
	Action               DirectCreationAction `json:"action"`
	Actor                *DirectCreationActor `json:"actor,omitempty"`
	IdempotencyKey       string               `json:"idempotency_key,omitempty"`
	OperationID          string               `json:"operation_id,omitempty"`
	ExcludedOperationIDs []string             `json:"excluded_operation_ids,omitempty"`
	QuoteItemsJSON       json.RawMessage      `json:"quote_items_json,omitempty"`
}

// GetAction returns the action field of DirectCreationRequest.
func (r *DirectCreationRequest) GetAction() DirectCreationAction { return r.Action }

// GetActor returns the actor field of DirectCreationRequest.
func (r *DirectCreationRequest) GetActor() *DirectCreationActor { return r.Actor }

// GetIdempotencyKey returns the idempotency_key field of DirectCreationRequest.
func (r *DirectCreationRequest) GetIdempotencyKey() string { return r.IdempotencyKey }

// GetOperationID returns the operation_id field of DirectCreationRequest.
func (r *DirectCreationRequest) GetOperationID() string { return r.OperationID }

// GetExcludedOperationIDs returns the excluded_operation_ids field of DirectCreationRequest.
func (r *DirectCreationRequest) GetExcludedOperationIDs() []string {
	if r == nil {
		return nil
	}
	return r.ExcludedOperationIDs
}

// GetQuoteItemsJSON returns the quote_items_json field of DirectCreationRequest.
func (r *DirectCreationRequest) GetQuoteItemsJSON() []byte {
	if r == nil {
		return nil
	}
	return r.QuoteItemsJSON
}

// DirectCreationResponse carries the Go-validated HTTP status & JSON payload back through Agent.
type DirectCreationResponse struct {
	StatusCode  int32           `json:"status_code"`
	ProblemCode string          `json:"problem_code,omitempty"`
	PayloadJSON json.RawMessage `json:"payload_json,omitempty"`
}

// GetStatusCode returns the status_code field of DirectCreationResponse.
func (r *DirectCreationResponse) GetStatusCode() int32 {
	if r == nil {
		return 0
	}
	return r.StatusCode
}

// ProjectSkillEntry represents one published or disabled skill returned to Agent.
type ProjectSkillEntry struct {
	SkillID      string            `json:"skill_id,omitempty"`
	Name         string            `json:"name"`
	Title        string            `json:"title,omitempty"`
	Description  string            `json:"description,omitempty"`
	Version      string            `json:"version,omitempty"`
	ResourceHash string            `json:"resource_hash,omitempty"`
	SourceKind   string            `json:"source_kind,omitempty"`
	Enabled      bool              `json:"enabled"`
	MetadataJSON json.RawMessage   `json:"metadata_json,omitempty"`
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

// GatewaySelectionResponse identifies the channel chosen for an upstream request.
type GatewaySelectionResponse struct {
	ChannelID string `json:"channel_id"`
}

// GetChannelID returns the channel_id field of GatewaySelectionResponse.
func (r *GatewaySelectionResponse) GetChannelID() string {
	if r == nil {
		return ""
	}
	return r.ChannelID
}

// SubmitRunInputResponse identifies the run and accepted input sequence.
type SubmitRunInputResponse struct {
	StatusCode int32  `json:"status_code"`
	ErrorCode  string `json:"error_code,omitempty"`
	RunID      string `json:"run_id,omitempty"`
	RequestID  string `json:"request_id,omitempty"`
	Attempt    string `json:"attempt,omitempty"`
	Sequence   int64  `json:"sequence,omitempty"`
}

// InteractionStep describes a decision step and whether the caller may omit it.
type InteractionStep struct {
	StepID  string `json:"step_id"`
	Title   string `json:"title"`
	CanOmit bool   `json:"can_omit"`
}

// RunInteraction lists the permitted actions and resolution of a pending run decision.
type RunInteraction struct {
	ID               string            `json:"id"`
	RunID            string            `json:"run_id"`
	Kind             string            `json:"kind"`
	Status           string            `json:"status"`
	Title            string            `json:"title"`
	AllowedActions   []string          `json:"allowed_actions"`
	ExpiresAt        string            `json:"expires_at,omitempty"`
	Steps            []InteractionStep `json:"steps,omitempty"`
	ResolutionAction string            `json:"resolution_action,omitempty"`
	DecisionID       string            `json:"decision_id,omitempty"`
}

// RunInteractionResponse pairs the interaction with the runtime status and error code.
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

// GatewaySDKApproval binds a registered non-Agent call to its Go reservation.
type GatewaySDKApproval struct {
	IntegrationID string `json:"integration_id"`
	SnapshotHash  string `json:"snapshot_hash"`
	Strategy      string `json:"strategy"`
	MaxAttempts   int    `json:"max_attempts"`
}
