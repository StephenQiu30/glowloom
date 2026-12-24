package catalog

import (
	"strings"
	"time"

	"github.com/google/uuid"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type billingConfigRecord struct {
	ID                    int16      `gorm:"column:id;primaryKey"`
	MicrosPerCredit       int64      `gorm:"column:micros_per_credit"`
	USDToCNYRate          string     `gorm:"column:usd_to_cny_rate;type:numeric(12,6)"`
	DefaultSaleMultiplier string     `gorm:"column:default_sale_multiplier;type:numeric(10,4)"`
	UpdatedBy             *uuid.UUID `gorm:"column:updated_by"`
	UpdatedAt             time.Time  `gorm:"column:updated_at"`
}

func (billingConfigRecord) TableName() string { return "ai.gateway_billing_config" }

type channelRecord struct {
	ID                uuid.UUID        `gorm:"column:id;primaryKey"`
	Slug              string           `gorm:"column:slug"`
	Name              string           `gorm:"column:name"`
	PresetID          string           `gorm:"column:preset_id"`
	APIFormat         string           `gorm:"column:api_format"`
	BaseURL           string           `gorm:"column:base_url"`
	LogoAssetID       *uuid.UUID       `gorm:"column:logo_asset_id"`
	Enabled           bool             `gorm:"column:enabled"`
	SortOrder         int              `gorm:"column:sort_order"`
	HeadersJSON       platformdb.JSONB `gorm:"column:headers_json;type:jsonb"`
	RetiredModelsJSON platformdb.JSONB `gorm:"column:retired_models_json;type:jsonb"`
	ExtraConfig       platformdb.JSONB `gorm:"column:extra_config;type:jsonb"`
	CreatedAt         time.Time        `gorm:"column:created_at"`
	UpdatedAt         time.Time        `gorm:"column:updated_at"`
	DeletedAt         *time.Time       `gorm:"column:deleted_at"`
}

func (channelRecord) TableName() string { return "ai.channel" }

type channelCredentialRecord struct {
	ID             uuid.UUID  `gorm:"column:id;primaryKey"`
	ChannelID      uuid.UUID  `gorm:"column:channel_id"`
	Name           string     `gorm:"column:name"`
	KeyLast4       string     `gorm:"column:key_last4"`
	KeyFingerprint string     `gorm:"column:key_fingerprint"`
	KeyID          string     `gorm:"column:key_id"`
	Ciphertext     []byte     `gorm:"column:ciphertext"`
	QuotaGroup     string     `gorm:"column:quota_group"`
	MaxConcurrency int        `gorm:"column:max_concurrency"`
	RPMLimit       int        `gorm:"column:rpm_limit"`
	Weight         int        `gorm:"column:weight"`
	State          string     `gorm:"column:state"`
	LastVerifiedAt *time.Time `gorm:"column:last_verified_at"`
	CreatedAt      time.Time  `gorm:"column:created_at"`
	UpdatedAt      time.Time  `gorm:"column:updated_at"`
}

func (channelCredentialRecord) TableName() string { return "ai.channel_credential" }

type logicalModelRecord struct {
	CurrentReleaseID   *uuid.UUID       `gorm:"column:current_release_id;->"`
	ID                 uuid.UUID        `gorm:"column:id;primaryKey"`
	Code               string           `gorm:"column:code"`
	Name               string           `gorm:"column:name"`
	Icon               string           `gorm:"column:icon"`
	Description        string           `gorm:"column:description"`
	Capability         string           `gorm:"column:capability"`
	Enabled            bool             `gorm:"column:enabled"`
	SortOrder          int              `gorm:"column:sort_order"`
	ActiveRevisionID   *uuid.UUID       `gorm:"column:active_revision_id"`
	LegacyModelIDsJSON platformdb.JSONB `gorm:"column:legacy_model_ids_json;type:jsonb"`
	PricingMode        string           `gorm:"column:pricing_mode"`
	SaleMultiplier     *string          `gorm:"column:sale_multiplier;type:numeric(10,4)"`
	SalePriceJSON      platformdb.JSONB `gorm:"column:sale_price_json;type:jsonb"`
	SaleTariffJSON     platformdb.JSONB `gorm:"column:sale_tariff_json;type:jsonb"`
	PricingReady       bool             `gorm:"column:pricing_ready"`
	CreatedAt          time.Time        `gorm:"column:created_at"`
	UpdatedAt          time.Time        `gorm:"column:updated_at"`
	ArchivedAt         *time.Time       `gorm:"column:archived_at"`
}

func (logicalModelRecord) TableName() string { return "ai.logical_model" }

type logicalModelRevisionRecord struct {
	ID                 uuid.UUID        `gorm:"column:id;primaryKey"`
	LogicalModelID     uuid.UUID        `gorm:"column:logical_model_id"`
	Version            int              `gorm:"column:version"`
	CapabilitySpecJSON platformdb.JSONB `gorm:"column:capability_spec_json;type:jsonb"`
	DefaultOptionsJSON platformdb.JSONB `gorm:"column:default_options_json;type:jsonb"`
	CreatedAt          time.Time        `gorm:"column:created_at"`
}

func (logicalModelRevisionRecord) TableName() string { return "ai.logical_model_revision" }

type logicalModelRouteRecord struct {
	ID                uuid.UUID        `gorm:"column:id;primaryKey"`
	RevisionID        uuid.UUID        `gorm:"column:revision_id"`
	ChannelID         uuid.UUID        `gorm:"column:channel_id"`
	UpstreamModelID   string           `gorm:"column:upstream_model_id"`
	Protocol          string           `gorm:"column:protocol"`
	VariantsJSON      platformdb.JSONB `gorm:"column:variants_json;type:jsonb"`
	Priority          int              `gorm:"column:priority"`
	Weight            int              `gorm:"column:weight"`
	Enabled           bool             `gorm:"column:enabled"`
	UpstreamDelisted  bool             `gorm:"column:upstream_delisted"`
	PurchasePriceJSON platformdb.JSONB `gorm:"column:purchase_price_json;type:jsonb"`
	CreatedAt         time.Time        `gorm:"column:created_at"`
	UpdatedAt         time.Time        `gorm:"column:updated_at"`
}

func (logicalModelRouteRecord) TableName() string { return "ai.logical_model_route" }

type gatewayRequestRecord struct {
	ID               uuid.UUID        `gorm:"column:id;primaryKey"`
	ScopeID          *uuid.UUID       `gorm:"column:scope_id"`
	ActorID          *uuid.UUID       `gorm:"column:actor_id"`
	ProjectID        *uuid.UUID       `gorm:"column:project_id"`
	RunID            *uuid.UUID       `gorm:"column:run_id"`
	Origin           string           `gorm:"column:origin"`
	IdempotencyKey   string           `gorm:"column:idempotency_key"`
	ModelCode        string           `gorm:"column:model_code"`
	RevisionID       *uuid.UUID       `gorm:"column:revision_id"`
	Capability       string           `gorm:"column:capability"`
	Stream           bool             `gorm:"column:stream"`
	State            string           `gorm:"column:state"`
	SaleMicros       int64            `gorm:"column:sale_micros"`
	PurchaseMicros   int64            `gorm:"column:purchase_micros"`
	MarginMicros     int64            `gorm:"column:margin_micros"`
	ChargedCredits   int64            `gorm:"column:charged_credits"`
	UsageSummaryJSON platformdb.JSONB `gorm:"column:usage_summary_json;type:jsonb"`
	RouteID          *uuid.UUID       `gorm:"column:route_id"`
	CredentialID     *uuid.UUID       `gorm:"column:credential_id"`
	ErrorCode        string           `gorm:"column:error_code"`
	ErrorMessage     string           `gorm:"column:error_message"`
	TotalLatencyMS   int              `gorm:"column:total_latency_ms"`
	CreatedAt        time.Time        `gorm:"column:created_at"`
	UpdatedAt        time.Time        `gorm:"column:updated_at"`
}

func (gatewayRequestRecord) TableName() string { return "ai.gateway_request" }

type gatewayAttemptRecord struct {
	ID                    uuid.UUID        `gorm:"column:id;primaryKey"`
	RequestID             uuid.UUID        `gorm:"column:request_id"`
	AttemptNo             int              `gorm:"column:attempt_no"`
	ChannelID             *uuid.UUID       `gorm:"column:channel_id"`
	ChannelName           string           `gorm:"column:channel_name"`
	RouteID               *uuid.UUID       `gorm:"column:route_id"`
	CredentialID          *uuid.UUID       `gorm:"column:credential_id"`
	ResolvedUpstreamModel string           `gorm:"column:resolved_upstream_model"`
	Protocol              string           `gorm:"column:protocol"`
	UpstreamRequestID     string           `gorm:"column:upstream_request_id"`
	UpstreamTaskID        string           `gorm:"column:upstream_task_id"`
	State                 string           `gorm:"column:state"`
	FailureCode           string           `gorm:"column:failure_code"`
	FailureMessage        string           `gorm:"column:failure_message"`
	LatencyMS             int              `gorm:"column:latency_ms"`
	TTFTMS                int              `gorm:"column:ttft_ms"`
	UsageJSON             platformdb.JSONB `gorm:"column:usage_json;type:jsonb"`
	PurchaseMicros        int64            `gorm:"column:purchase_micros"`
	StartedAt             time.Time        `gorm:"column:started_at"`
	FinishedAt            *time.Time       `gorm:"column:finished_at"`
}

func (gatewayAttemptRecord) TableName() string { return "ai.gateway_attempt" }

func marshalJSONB(v any, fallback string) platformdb.JSONB {
	return platformdb.MarshalJSONB(v, fallback)
}

// trimDecimalString trims trailing fractional zeros from Postgres numeric strings (e.g. "8.000000" -> "8").
func trimDecimalString(raw string) string {
	s := strings.TrimSpace(raw)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(s, "0")
		s = strings.TrimRight(s, ".")
	}
	return s
}
