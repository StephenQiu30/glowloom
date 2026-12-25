// Package model defines pure, framework-free domain contracts for Glowloom's
// unified OpenRouter-style and BeefTV-aligned AI Gateway.
package model

import (
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
)

// Domain sentinel errors shared across catalog, adapter, and ingress layers.
var (
	ErrInvalid            = errors.New("invalid gateway request")
	ErrNotFound           = errors.New("gateway resource not found")
	ErrConflict           = errors.New("gateway resource conflict")
	ErrUnauthorized       = errors.New("integration_grant_invalid")
	ErrForbidden          = errors.New("gateway access forbidden")
	ErrUnavailable        = errors.New("no healthy gateway route available")
	ErrPreSendRejected    = errors.New("upstream rejected before processing")
	ErrSubmissionUnknown  = errors.New("upstream submission outcome unknown")
	ErrUnsupportedFeature = errors.New("unsupported parameter or protocol feature")
)

// Capability identifies the top-level AI modality of a logical model.
type Capability string

// Supported model capabilities.
const (
	CapabilityChat      Capability = "chat"
	CapabilityEmbedding Capability = "embedding"
	CapabilityImage     Capability = "image"
	CapabilityVideo     Capability = "video"
	CapabilityAudio     Capability = "audio"
)

// APIFormat identifies the provider connection wire family (BeefTV-aligned).
type APIFormat string

// Channel API formats.
const (
	APIFormatOpenAI           APIFormat = "openai"
	APIFormatAnthropic        APIFormat = "anthropic"
	APIFormatGemini           APIFormat = "gemini"
	APIFormatVolcengineArk    APIFormat = "volcengine_ark"
	APIFormatVolcengineSpeech APIFormat = "volcengine_speech"
	APIFormatVolcengineMusic  APIFormat = "volcengine_music"
	APIFormatVolcengineAvatar APIFormat = "volcengine_avatar"
	APIFormatVolcengineMotion APIFormat = "volcengine_motion"
)

// Protocol identifies the exact upstream execution protocol for a route.
type Protocol string

// Upstream request protocols.
const (
	ProtocolOpenAIChat       Protocol = "openai_chat"
	ProtocolOpenAIResponses  Protocol = "openai_responses"
	ProtocolAnthropic        Protocol = "anthropic"
	ProtocolGemini           Protocol = "gemini"
	ProtocolOpenAIEmbedding  Protocol = "openai_embedding"
	ProtocolArkEmbedding     Protocol = "ark_embedding"
	ProtocolOpenAIImage      Protocol = "openai_image"
	ProtocolOpenRouterImage  Protocol = "openrouter_image"
	ProtocolArkImage         Protocol = "ark_image"
	ProtocolVercelImage      Protocol = "vercel_image"
	ProtocolBytePlusImage    Protocol = "byteplus_image"
	ProtocolArkVideo         Protocol = "ark_video"
	ProtocolOpenRouterVideo  Protocol = "openrouter_video"
	ProtocolBytePlusVideo    Protocol = "byteplus_video"
	ProtocolVolcengineAvatar Protocol = "volcengine_avatar"
	ProtocolVolcengineMotion Protocol = "volcengine_motion"
	ProtocolVolcengineSpeech Protocol = "volcengine_speech"
	ProtocolArkAudio         Protocol = "ark_audio"
	ProtocolVolcengineMusic  Protocol = "volcengine_music"
)

// CredentialState controls credential eligibility in the multi-key pool.
type CredentialState string

// Credential lifecycle states.
const (
	CredentialActive   CredentialState = "active"
	CredentialDraining CredentialState = "draining"
	CredentialDisabled CredentialState = "disabled"
)

// PricingMode governs how a logical model is priced without blocking activation.
type PricingMode string

// Logical model pricing modes.
const (
	PricingCatalogDefault PricingMode = "catalog_default"
	PricingPassthrough    PricingMode = "passthrough"
	PricingCustom         PricingMode = "custom"
	PricingFree           PricingMode = "free"
)

// CredentialSecret holds the decrypted upstream secret material.
type CredentialSecret struct {
	APIKey          string `json:"api_key,omitempty"`
	AccessKeyID     string `json:"access_key_id,omitempty"`
	SecretAccessKey string `json:"secret_access_key,omitempty"`
}

// IsEmpty reports whether no usable secret field is populated.
func (s CredentialSecret) IsEmpty() bool {
	return s.APIKey == "" && (s.AccessKeyID == "" || s.SecretAccessKey == "")
}

// PrimaryValue returns the key material used for masking and fingerprinting.
func (s CredentialSecret) PrimaryValue() string {
	if s.APIKey != "" {
		return s.APIKey
	}
	return s.AccessKeyID + ":" + s.SecretAccessKey
}

// ProviderPreset defines a BeefTV-style provider template shown in the 2-step add wizard.
type ProviderPreset struct {
	ID                   string            `json:"id"`
	Name                 string            `json:"name"`
	Subtitle             string            `json:"subtitle"`
	Category             string            `json:"category"` // aggregator | vendor | custom
	Icon                 string            `json:"icon"`
	APIFormat            APIFormat         `json:"api_format"`
	DefaultBaseURL       string            `json:"default_base_url"`
	WebsiteURL           string            `json:"website_url,omitempty"`
	KeysURL              string            `json:"keys_url,omitempty"`
	AuthMode             string            `json:"auth_mode"` // api_key | ak_sk
	SupportsLiveFetch    bool              `json:"supports_live_fetch"`
	SupportsManualModels bool              `json:"supports_manual_models"`
	DefaultHeaders       map[string]string `json:"default_headers,omitempty"`
	CuratedModels        []CatalogModel    `json:"curated_models,omitempty"`
}

// CatalogModel represents a discovered or reference-enriched model item.
type CatalogModel struct {
	ID                string                `json:"id"`
	LogicalCode       string                `json:"logical_code,omitempty"`
	DisplayName       string                `json:"display_name,omitempty"`
	Capability        Capability            `json:"capability"`
	Protocol          Protocol              `json:"protocol"`
	Icon              string                `json:"icon,omitempty"`
	ContextWindow     int                   `json:"context_window,omitempty"`
	MaxOutputTokens   int                   `json:"max_output_tokens,omitempty"`
	InputModalities   []string              `json:"input_modalities,omitempty"`
	ReasoningEfforts  []string              `json:"reasoning_efforts,omitempty"`
	SupportsTools     bool                  `json:"supports_tools,omitempty"`
	SupportsStreaming bool                  `json:"supports_streaming,omitempty"`
	Source            string                `json:"source,omitempty"` // live | curated | manual
	PriceReference    *PriceSpec            `json:"price_reference,omitempty"`
	CapabilitySpec    map[string]any        `json:"capability_spec,omitempty"`
	DefaultOptions    map[string]any        `json:"default_options,omitempty"`
	Variants          []ChannelModelVariant `json:"variants,omitempty"`
}

// PriceSpec stores optional per-million-token or per-unit pricing metadata.
type PriceSpec struct {
	Currency           string  `json:"currency,omitempty"` // USD | CNY
	InputPerMillion    float64 `json:"input_per_million,omitempty"`
	OutputPerMillion   float64 `json:"output_per_million,omitempty"`
	CachedPerMillion   float64 `json:"cached_per_million,omitempty"`
	PerRequest         float64 `json:"per_request,omitempty"`
	PerImage           float64 `json:"per_image,omitempty"`
	PerSecond          float64 `json:"per_second,omitempty"`
	Per1KChars         float64 `json:"per_1k_chars,omitempty"`
	ObservedFromSource string  `json:"observed_from_source,omitempty"`
}

// Channel represents a configured upstream provider connection (BeefTV ModelChannel).
type Channel struct {
	ID             uuid.UUID               `json:"id"`
	Slug           string                  `json:"slug"`
	Name           string                  `json:"name"`
	PresetID       string                  `json:"preset_id"`
	APIFormat      APIFormat               `json:"api_format"`
	BaseURL        string                  `json:"base_url"`
	LogoAssetID    *uuid.UUID              `json:"logo_asset_id,omitempty"`
	LogoURL        string                  `json:"logo_url,omitempty"`
	Enabled        bool                    `json:"enabled"`
	SortOrder      int                     `json:"sort_order"`
	Headers        map[string]string       `json:"headers,omitempty"`
	RetiredModels  []string                `json:"retired_models,omitempty"`
	ExtraConfig    map[string]any          `json:"extra_config,omitempty"`
	Credentials    []Credential            `json:"credentials,omitempty"`
	ModelCount     int                     `json:"model_count"`
	SelectedModels []ChannelModelSelection `json:"selected_models,omitempty"`
	CreatedAt      time.Time               `json:"created_at"`
	UpdatedAt      time.Time               `json:"updated_at"`
}

// Credential represents one encrypted API key (or AK/SK pair) under a Channel.
type Credential struct {
	ID             uuid.UUID       `json:"id"`
	ChannelID      uuid.UUID       `json:"channel_id"`
	Name           string          `json:"name"`
	KeyLast4       string          `json:"key_last4"`
	KeyFingerprint string          `json:"key_fingerprint,omitempty"`
	KeyID          string          `json:"key_id"`
	Ciphertext     []byte          `json:"-"`
	QuotaGroup     string          `json:"quota_group"`
	MaxConcurrency int             `json:"max_concurrency"`
	RPMLimit       int             `json:"rpm_limit"`
	Weight         int             `json:"weight"`
	State          CredentialState `json:"state"`
	LastVerifiedAt *time.Time      `json:"last_verified_at,omitempty"`
	CreatedAt      time.Time       `json:"created_at"`
	UpdatedAt      time.Time       `json:"updated_at"`
}

// ChannelModelVariant maps an option selector (e.g. resolution/duration/mode) to an upstream SKU.
type ChannelModelVariant struct {
	Selector        map[string]string `json:"selector"`
	UpstreamModelID string            `json:"upstream_model_id"`
	Enabled         bool              `json:"enabled"`
}

// ChannelModelSelection represents one model selected on a Channel during BeefTV-style save.
type ChannelModelSelection struct {
	UpstreamModelID string                `json:"upstream_model_id"`
	LogicalCode     string                `json:"logical_code,omitempty"`
	DisplayName     string                `json:"display_name,omitempty"`
	Capability      Capability            `json:"capability"`
	Protocol        Protocol              `json:"protocol,omitempty"`
	Enabled         bool                  `json:"enabled"`
	Priority        int                   `json:"priority"`
	Weight          int                   `json:"weight"`
	Variants        []ChannelModelVariant `json:"variants,omitempty"`
	CapabilitySpec  map[string]any        `json:"capability_spec,omitempty"`
	DefaultOptions  map[string]any        `json:"default_options,omitempty"`
	PurchasePrice   *PriceSpec            `json:"purchase_price,omitempty"`
}

// TextRatesCNY uses decimal strings per million tokens.
type TextRatesCNY struct {
	CacheWrite  string `json:"cache_write,omitempty"`
	LongFrom    int64  `json:"long_from,omitempty"`
	LongInput   string `json:"long_input,omitempty"`
	LongCached  string `json:"long_cached,omitempty"`
	LongWrite   string `json:"long_write,omitempty"`
	LongOutput  string `json:"long_output,omitempty"`
	Input       string `json:"input"`
	CachedInput string `json:"cached_input"`
	Output      string `json:"output"`
}

// PublishedChat is the read-only terms returned to administrators.
type PublishedChat struct {
	OffPeakSale     *TextRatesCNY `json:"off_peak_sale,omitempty"`
	OffPeakPurchase *TextRatesCNY `json:"off_peak_purchase,omitempty"`
	Sale            TextRatesCNY  `json:"sale"`
	Purchase        TextRatesCNY  `json:"purchase"`
	MaxInput        int64         `json:"max_input_tokens"`
	MaxOutput       int64         `json:"max_output_tokens"`
	RouteID         uuid.UUID     `json:"route_id"`
}

// PublishedMediaRate reports exact yuan per billing unit for one metric.
type PublishedMediaRate struct {
	Metric   string `json:"metric" binding:"required"`
	Sale     string `json:"sale" binding:"required"`
	Purchase string `json:"purchase" binding:"required"`
}

// PublishedMedia exposes the effective media terms of the active release.
type PublishedMedia struct {
	RouteID              uuid.UUID            `json:"route_id"`
	Modes                []string             `json:"modes"`
	Rates                []PublishedMediaRate `json:"rates"`
	FreeReferenceImages  int64                `json:"free_reference_images"`
	MaxSupplementCredits int64                `json:"max_supplement_credits"`
}

// PublishedTerms carries the approved terms for one model capability.
type PublishedTerms struct {
	AdminSummary   string          `json:"-"`
	PublishedChat  *PublishedChat  `json:"published_chat,omitempty"`
	PublishedMedia *PublishedMedia `json:"published_media,omitempty"`
}

// RouteID identifies the approved route, if any.
func (t PublishedTerms) RouteID() uuid.UUID {
	if t.PublishedChat != nil {
		return t.PublishedChat.RouteID
	}
	if t.PublishedMedia != nil {
		return t.PublishedMedia.RouteID
	}
	return uuid.Nil
}

// BillingConfig holds platform-level AI Gateway billing benchmarks.
// MicrosPerCredit is fixed at 100,000 (1 credit = 0.1 CNY, 1 CNY = 10 credits).
type BillingConfig struct {
	MicrosPerCredit       int64      `json:"micros_per_credit"`
	USDToCNYRate          string     `json:"usd_to_cny_rate"`
	DefaultSaleMultiplier string     `json:"default_sale_multiplier"`
	UpdatedBy             *uuid.UUID `json:"updated_by,omitempty"`
	UpdatedAt             *time.Time `json:"updated_at,omitempty"`
}

// TariffKind selects how a logical model's base unit price is metered.
type TariffKind string

// TariffToken and the other tariff kinds identify the billable unit.
const (
	TariffToken      TariffKind = "token"
	TariffPerImage   TariffKind = "per_image"
	TariffPerSecond  TariffKind = "per_second"
	TariffPerRequest TariffKind = "per_request"
)

// TokenTierSpec defines long-context stepped rates per million tokens.
type TokenTierSpec struct {
	InputTokensAbove      int64  `json:"input_tokens_above"`
	InputPerMillion       string `json:"input_per_million"`
	CachedInputPerMillion string `json:"cached_input_per_million,omitempty"`
	CacheWritePerMillion  string `json:"cache_write_per_million,omitempty"`
	OutputPerMillion      string `json:"output_per_million"`
}

// TariffSpec is the single source of truth for logical model sale pricing
// and route purchase pricing across all capabilities.
type TariffSpec struct {
	Kind                  TariffKind        `json:"kind"`
	Currency              string            `json:"currency"` // "USD" | "CNY"
	UseGlobalFX           bool              `json:"use_global_fx"`
	CustomFX              string            `json:"custom_fx,omitempty"`
	Multiplier            string            `json:"multiplier,omitempty"` // empty inherits global default (1.1)
	InputPerMillion       string            `json:"input_per_million,omitempty"`
	CachedInputPerMillion string            `json:"cached_input_per_million,omitempty"`
	CacheWritePerMillion  string            `json:"cache_write_per_million,omitempty"`
	OutputPerMillion      string            `json:"output_per_million,omitempty"`
	Tiers                 []TokenTierSpec   `json:"tiers,omitempty"`
	BaseUnitPrice         string            `json:"base_unit_price,omitempty"`
	OptionPrices          map[string]string `json:"option_prices,omitempty"`
	FreeRefImages         int               `json:"free_reference_images,omitempty"`
	RefImageUnitPrice     string            `json:"reference_image_unit_price,omitempty"`
}

// LogicalModel is the single creator/SDK/Agent-facing model entry.
type LogicalModel struct {
	ActiveRoutes        []LogicalModelRoute `json:"active_routes,omitempty"`
	CanToggle           bool                `json:"can_toggle,omitempty"`
	ToggleBlockedReason string              `json:"toggle_blocked_reason,omitempty"`
	EnableSkipReason    string              `json:"enable_skip_reason,omitempty"`
	DisableSkipReason   string              `json:"disable_skip_reason,omitempty"`
	ID                  uuid.UUID           `json:"id"`
	Code                string              `json:"code"`
	Name                string              `json:"name"`
	Icon                string              `json:"icon,omitempty"`
	Description         string              `json:"description,omitempty"`
	Capability          Capability          `json:"capability"`
	Enabled             bool                `json:"enabled"`
	SortOrder           int                 `json:"sort_order"`
	ActiveRevisionID    *uuid.UUID          `json:"active_revision_id,omitempty"`
	LegacyModelIDs      []string            `json:"legacy_model_ids,omitempty"`
	PricingMode         PricingMode         `json:"pricing_mode,omitempty"`
	SaleMultiplier      string              `json:"sale_multiplier,omitempty"`
	SaleTariff          *TariffSpec         `json:"sale_tariff,omitempty"`
	PricingReady        bool                `json:"pricing_ready"`
	CreditSummary       string              `json:"credit_summary,omitempty"`
	PublishedTerms
	SalePrice        *PriceSpec          `json:"sale_price,omitempty"`
	CapabilitySpec   map[string]any      `json:"capability_spec,omitempty"`
	DefaultOptions   map[string]any      `json:"default_options,omitempty"`
	ConfiguredRoutes []LogicalModelRoute `json:"configured_routes,omitempty"`
	Routes           []LogicalModelRoute `json:"routes,omitempty"`
	Available        bool                `json:"available"`
	Status           string              `json:"status,omitempty"` // active | pending_pricing | no_route | disabled
	CreatedAt        time.Time           `json:"created_at"`
	UpdatedAt        time.Time           `json:"updated_at"`
}

// LogicalModelRoute binds a logical model revision to one upstream Channel model.
type LogicalModelRoute struct {
	ID                  uuid.UUID             `json:"id"`
	RevisionID          uuid.UUID             `json:"revision_id"`
	ChannelID           uuid.UUID             `json:"channel_id"`
	ChannelName         string                `json:"channel_name,omitempty"`
	ChannelPresetID     string                `json:"channel_preset_id,omitempty"`
	ChannelAPIFormat    APIFormat             `json:"channel_api_format,omitempty"`
	ChannelBaseURL      string                `json:"channel_base_url,omitempty"`
	HasActiveCredential bool                  `json:"has_active_credential"`
	ReviewCurrency      string                `json:"review_currency,omitempty"`
	CanReviewText       bool                  `json:"can_review_text"`
	CanReviewMedia      bool                  `json:"can_review_media"`
	ChannelEnabled      bool                  `json:"channel_enabled"`
	ChannelHeaders      map[string]string     `json:"-"`
	ChannelExtra        map[string]any        `json:"-"`
	UpstreamModelID     string                `json:"upstream_model_id"`
	Protocol            Protocol              `json:"protocol"`
	Variants            []ChannelModelVariant `json:"variants,omitempty"`
	Priority            int                   `json:"priority"`
	Weight              int                   `json:"weight"`
	Enabled             bool                  `json:"enabled"`
	UpstreamDelisted    bool                  `json:"upstream_delisted"`
	PurchasePrice       *PriceSpec            `json:"purchase_price,omitempty"`
	CreatedAt           time.Time             `json:"created_at"`
	UpdatedAt           time.Time             `json:"updated_at"`
}

// RouteIntent carries request-level constraints used for variant and capability matching.
type RouteIntent struct {
	Capability Capability
	Stream     bool
	NeedTools  bool
	Options    map[string]string
}

// ResolvedTarget is a concrete (Channel, Route, Credential, UpstreamModelID) chosen by Router.
type ResolvedTarget struct {
	Model         LogicalModel
	Route         LogicalModelRoute
	Credential    Credential
	Secret        CredentialSecret
	UpstreamModel string
	BaseURL       string
	Headers       map[string]string
	AllowPrivate  bool
	LeaseID       string
	QuotaGroup    string
}

// Usage is the normalized token/media accounting structure returned by every adapter.
type Usage struct {
	InputTokens       int64            `json:"input_tokens"`
	CachedInputTokens int64            `json:"cached_input_tokens,omitempty"`
	CacheWriteTokens  int64            `json:"cache_write_tokens,omitempty"`
	OutputTokens      int64            `json:"output_tokens"`
	ReasoningTokens   int64            `json:"reasoning_tokens,omitempty"`
	TotalTokens       int64            `json:"total_tokens"`
	Source            string           `json:"source"` // provider_usage | missing | reconciliation | not_charged
	Metrics           map[string]int64 `json:"metrics,omitempty"`
}

// CanonicalMessage represents a protocol-agnostic conversation message.
type CanonicalMessage struct {
	Role       string          `json:"role"`
	Content    json.RawMessage `json:"content,omitempty"`
	Name       string          `json:"name,omitempty"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
	ToolCalls  []ToolCall      `json:"tool_calls,omitempty"`
}

// ToolCall represents a single model function call.
type ToolCall struct {
	ID       string           `json:"id"`
	Type     string           `json:"type"`
	Function ToolCallFunction `json:"function"`
}

// ToolCallFunction carries function name and JSON arguments string.
type ToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// CanonicalChatRequest is the lossless internal text/multimodal request contract.
type CanonicalChatRequest struct {
	Model             string             `json:"model"`
	Messages          []CanonicalMessage `json:"messages"`
	Stream            bool               `json:"stream,omitempty"`
	MaxTokens         *int               `json:"max_tokens,omitempty"`
	Temperature       *float64           `json:"temperature,omitempty"`
	TopP              *float64           `json:"top_p,omitempty"`
	FrequencyPenalty  *float64           `json:"frequency_penalty,omitempty"`
	PresencePenalty   *float64           `json:"presence_penalty,omitempty"`
	Seed              *int64             `json:"seed,omitempty"`
	Stop              []string           `json:"stop,omitempty"`
	Tools             []json.RawMessage  `json:"tools,omitempty"`
	ToolChoice        json.RawMessage    `json:"tool_choice,omitempty"`
	ParallelToolCalls *bool              `json:"parallel_tool_calls,omitempty"`
	ResponseFormat    json.RawMessage    `json:"response_format,omitempty"`
	ReasoningEffort   string             `json:"reasoning_effort,omitempty"`
	User              string             `json:"user,omitempty"`
	UpstreamProvider  string             `json:"upstream_provider,omitempty"`
}

// CanonicalEmbeddingRequest represents a unified embedding call.
type CanonicalEmbeddingRequest struct {
	Model       string   `json:"model"`
	Inputs      []string `json:"inputs"`
	Dimensions  *int     `json:"dimensions,omitempty"`
	Instruction string   `json:"instruction,omitempty"`
}

// CanonicalEmbeddingResponse returns float vectors and usage.
type CanonicalEmbeddingResponse struct {
	Model             string      `json:"model"`
	Embeddings        [][]float64 `json:"embeddings"`
	Usage             Usage       `json:"usage"`
	ProviderRequestID string      `json:"provider_request_id,omitempty"`
}

// MediaRequest represents a unified image/video/audio generation or poll payload.
type MediaRequest struct {
	Model           string            `json:"model"`
	Capability      Capability        `json:"capability"`
	Operation       string            `json:"operation"`
	TaskID          string            `json:"task_id,omitempty"`
	Payload         json.RawMessage   `json:"payload"`
	Options         map[string]string `json:"options,omitempty"`
	TimeoutOverride time.Duration     `json:"-"`
}

// MediaResponse carries the normalized upstream receipt from a media submit or poll.
type MediaResponse struct {
	HTTPStatus        int             `json:"http_status"`
	Body              json.RawMessage `json:"body"`
	RawBytes          []byte          `json:"-"`
	ContentType       string          `json:"content_type,omitempty"`
	TaskID            string          `json:"task_id,omitempty"`
	Pending           bool            `json:"pending"`
	ProviderRequestID string          `json:"provider_request_id,omitempty"`
}

// RequestLogRecord is a summary row for the admin Request Log view.
type RequestLogRecord struct {
	Credits        *RequestCredits `json:"credits,omitempty"`
	ID             uuid.UUID       `json:"id"`
	CreatedAt      time.Time       `json:"created_at"`
	ModelCode      string          `json:"model_code"`
	Capability     Capability      `json:"capability"`
	Origin         string          `json:"origin"`
	Stream         bool            `json:"stream"`
	State          string          `json:"state"`
	SaleMicros     int64           `json:"sale_micros"`
	PurchaseMicros int64           `json:"purchase_micros"`
	MarginMicros   int64           `json:"margin_micros"`
	ChargedCredits int64           `json:"charged_credits"`
	UsageSummary   *Usage          `json:"usage_summary,omitempty"`
	ErrorCode      string          `json:"error_code,omitempty"`
	ErrorMessage   string          `json:"error_message,omitempty"`
	TotalLatencyMS int             `json:"total_latency_ms"`
	AttemptCount   int             `json:"attempt_count"`
	Channels       string          `json:"channels"`
	Attempts       []AttemptRecord `json:"attempts,omitempty"`
}

// RequestAnalyticsSummary aggregates revenue, procurement cost, margin, and latency.
type RequestAnalyticsSummary struct {
	TotalRequests       int64   `json:"total_requests"`
	SucceededRequests   int64   `json:"succeeded_requests"`
	FailedRequests      int64   `json:"failed_requests"`
	SuccessRate         float64 `json:"success_rate"`
	TotalChargedCredits int64   `json:"total_charged_credits"`
	TotalSaleMicros     int64   `json:"total_sale_micros"`
	TotalPurchaseMicros int64   `json:"total_purchase_micros"`
	TotalMarginMicros   int64   `json:"total_margin_micros"`
	AvgLatencyMS        int64   `json:"avg_latency_ms"`
}

// RequestCredits shows the original authorization alongside its current
// balance. A legacy request without a wallet hold has no projection.
type RequestCredits struct {
	Reserved     int64 `json:"reserved"`
	Authorized   int64 `json:"authorized"`
	Held         int64 `json:"held"`
	ExtraCharged int64 `json:"extra_charged"`
	Released     int64 `json:"released"`
	Overage      int64 `json:"overage"`
}

// AttemptRecord captures one concrete upstream attempt under a RequestLogRecord.
type AttemptRecord struct {
	ID                    uuid.UUID  `json:"id"`
	RequestID             uuid.UUID  `json:"request_id"`
	AttemptNo             int        `json:"attempt_no"`
	ChannelID             *uuid.UUID `json:"channel_id,omitempty"`
	ChannelName           string     `json:"channel_name"`
	RouteID               *uuid.UUID `json:"route_id,omitempty"`
	CredentialID          *uuid.UUID `json:"credential_id,omitempty"`
	ResolvedUpstreamModel string     `json:"resolved_upstream_model"`
	Protocol              string     `json:"protocol"`
	UpstreamRequestID     string     `json:"upstream_request_id,omitempty"`
	UpstreamTaskID        string     `json:"upstream_task_id,omitempty"`
	State                 string     `json:"state"`
	FailureCode           string     `json:"failure_code,omitempty"`
	FailureMessage        string     `json:"failure_message,omitempty"`
	LatencyMS             int        `json:"latency_ms"`
	TTFTMS                int        `json:"ttft_ms"`
	Usage                 *Usage     `json:"usage,omitempty"`
	PurchaseMicros        int64      `json:"purchase_micros"`
	StartedAt             time.Time  `json:"started_at"`
	FinishedAt            *time.Time `json:"finished_at,omitempty"`
}
