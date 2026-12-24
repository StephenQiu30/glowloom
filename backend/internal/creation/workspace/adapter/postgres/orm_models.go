package postgres

import (
	"database/sql/driver"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// pgUUIDArray serializes a UUID slice as a PostgreSQL uuid[] literal for pgx/v5.
type pgUUIDArray []uuid.UUID

func (a pgUUIDArray) Value() (driver.Value, error) {
	if len(a) == 0 {
		return "{}", nil
	}
	var b strings.Builder
	b.WriteByte('{')
	for i, id := range a {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(id.String())
	}
	b.WriteByte('}')
	return b.String(), nil
}

// advisoryLockKeyed acquires a PostgreSQL transaction-scoped advisory lock by namespace and hashed key.
func advisoryLockKeyed(tx *gorm.DB, namespace int, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(?, hashtext(?))`, namespace, key).Error
}

// advisoryLockExtended acquires a PostgreSQL transaction-scoped advisory lock using hashtextextended.
func advisoryLockExtended(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`, key).Error
}

// ensureCreationWallet invokes the PostgreSQL stored function billing.ensure_creation_wallet.
func ensureCreationWallet(tx *gorm.DB, ownerScope uuid.UUID) error {
	return tx.Exec(`SELECT billing.ensure_creation_wallet(?)`, ownerScope).Error
}

func readClockTimestamp(tx *gorm.DB) (time.Time, error) {
	var now time.Time
	err := tx.Table("(SELECT 1) AS _").Select("clock_timestamp()").Scan(&now).Error
	return now, err
}

func insertOutboxEvent(tx *gorm.DB, id uuid.UUID, topic, partitionKey string, payload []byte) *gorm.DB {
	return tx.Create(&outboxRecord{
		ID:           id,
		Topic:        topic,
		PartitionKey: partitionKey,
		Payload:      platformdb.JSONB(payload),
	})
}

type outboxRecord struct {
	ID           uuid.UUID        `gorm:"column:id;primaryKey"`
	Topic        string           `gorm:"column:topic"`
	PartitionKey string           `gorm:"column:partition_key"`
	Payload      platformdb.JSONB `gorm:"column:payload;type:jsonb"`
}

func (outboxRecord) TableName() string { return "infra.outbox" }

type idempotencyRecord struct {
	ID           uuid.UUID        `gorm:"column:id;primaryKey"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	IdemKey      string           `gorm:"column:idem_key"`
	RequestHash  string           `gorm:"column:request_hash"`
	StatusCode   int              `gorm:"column:status_code"`
	ResponseBody platformdb.JSONB `gorm:"column:response_body;type:jsonb"`
	ExpiresAt    time.Time        `gorm:"column:expires_at"`
	CreateTime   time.Time        `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime   time.Time        `gorm:"column:update_time;autoUpdateTime:false"`
}

func (idempotencyRecord) TableName() string { return "infra.idempotency_record" }

type securityEventRecord struct {
	ID           uuid.UUID        `gorm:"column:id;primaryKey"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	TargetUserID *uuid.UUID       `gorm:"column:target_user_id"`
	TeamID       uuid.UUID        `gorm:"column:team_id"`
	ScopeKind    string           `gorm:"column:scope_kind"`
	Action       string           `gorm:"column:action"`
	Result       string           `gorm:"column:result"`
	Reason       string           `gorm:"column:reason"`
	CreatedAt    time.Time        `gorm:"column:created_at;autoCreateTime:false"`
	SafeDiff     platformdb.JSONB `gorm:"column:safe_diff;type:jsonb"`
}

func (securityEventRecord) TableName() string { return "identity.security_event" }

type projectRecord struct {
	ID                  uuid.UUID  `gorm:"column:id;primaryKey"`
	OrgID               uuid.UUID  `gorm:"column:org_id"`
	OwnerScopeID        uuid.UUID  `gorm:"column:owner_scope_id"`
	OwnerID             *uuid.UUID `gorm:"column:owner_id"`
	InitialCanvasID     *uuid.UUID `gorm:"column:initial_canvas_id"`
	StyleKey            *string    `gorm:"column:style_key"`
	Name                string     `gorm:"column:name"`
	Description         string     `gorm:"column:description"`
	AspectRatio         string     `gorm:"column:aspect_ratio"`
	StyleType           string     `gorm:"column:style_type"`
	StyleSubtype        *string    `gorm:"column:style_subtype"`
	StylePresetID       *uuid.UUID `gorm:"column:style_preset_id"`
	Resolution          string     `gorm:"column:resolution"`
	AllowOverseasModels bool       `gorm:"column:allow_overseas_models"`
	IndependentCanvas   bool       `gorm:"column:independent_canvas"`
	IndependentMedia    bool       `gorm:"column:independent_media"`
	Status              string     `gorm:"column:status"`
	Revision            int64      `gorm:"column:revision"`
	CreateTime          time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime          time.Time  `gorm:"column:update_time;autoUpdateTime:false"`
}

func (projectRecord) TableName() string { return "workspace.project" }

type projectActivityRecord struct {
	ProjectID  uuid.UUID `gorm:"column:project_id;primaryKey"`
	ModifiedAt time.Time `gorm:"column:modified_at"`
	Basis      string    `gorm:"column:basis"`
}

func (projectActivityRecord) TableName() string { return "workspace.project_activity" }

type budgetRecord struct {
	ID          uuid.UUID `gorm:"column:id;primaryKey"`
	ProjectID   uuid.UUID `gorm:"column:project_id"`
	LimitMicros int64     `gorm:"column:limit_micros"`
}

func (budgetRecord) TableName() string { return "billing.budget" }

type projectCreationReceiptRecord struct {
	ActorID              uuid.UUID         `gorm:"column:actor_id"`
	IdemKey              uuid.UUID         `gorm:"column:idem_key"`
	RequestHash          string            `gorm:"column:request_hash"`
	ProjectID            uuid.UUID         `gorm:"column:project_id"`
	ResponseBody         platformdb.JSONB  `gorm:"column:response_body;type:jsonb"`
	CanvasOperationID    *uuid.UUID        `gorm:"column:canvas_operation_id"`
	CanvasProvisionState *string           `gorm:"column:canvas_provision_state"`
	CanvasExecution      *platformdb.JSONB `gorm:"column:canvas_execution;type:jsonb"`
}

func (projectCreationReceiptRecord) TableName() string { return "workspace.project_creation_receipt" }

type projectChangeCommandRecord struct {
	ID            uuid.UUID        `gorm:"column:id;primaryKey"`
	OrgID         uuid.UUID        `gorm:"column:org_id"`
	ProjectID     uuid.UUID        `gorm:"column:project_id"`
	ActorID       uuid.UUID        `gorm:"column:actor_id"`
	IdemKey       uuid.UUID        `gorm:"column:idem_key"`
	Action        string           `gorm:"column:action"`
	RequestSHA256 string           `gorm:"column:request_sha256"`
	StatusCode    int              `gorm:"column:status_code"`
	ResponseBody  platformdb.JSONB `gorm:"column:response_body;type:jsonb"`
}

func (projectChangeCommandRecord) TableName() string { return "workspace.project_change_command" }

type projectRetentionJobRecord struct {
	ProjectID       uuid.UUID `gorm:"column:project_id"`
	OrgID           uuid.UUID `gorm:"column:org_id"`
	OwnerScopeID    uuid.UUID `gorm:"column:owner_scope_id"`
	DeletedRevision int64     `gorm:"column:deleted_revision"`
	PurgeAfter      time.Time `gorm:"column:purge_after"`
}

func (projectRetentionJobRecord) TableName() string { return "workspace.project_retention_job" }

type projectCopyJobRecord struct {
	ID                uuid.UUID        `gorm:"column:id;primaryKey"`
	OrgID             uuid.UUID        `gorm:"column:org_id"`
	OwnerScopeID      uuid.UUID        `gorm:"column:owner_scope_id"`
	ActorID           uuid.UUID        `gorm:"column:actor_id"`
	SourceProjectID   uuid.UUID        `gorm:"column:source_project_id"`
	SourceRevision    int64            `gorm:"column:source_revision"`
	TargetProjectID   uuid.UUID        `gorm:"column:target_project_id"`
	TargetName        string           `gorm:"column:target_name"`
	Status            string           `gorm:"column:status"`
	Stage             string           `gorm:"column:stage"`
	Manifest          platformdb.JSONB `gorm:"column:manifest;type:jsonb"`
	WorkspaceSnapshot platformdb.JSONB `gorm:"column:workspace_snapshot;type:jsonb"`
	IdemKey           uuid.UUID        `gorm:"column:idem_key"`
	RequestSHA256     string           `gorm:"column:request_sha256"`
	AdmissionResponse platformdb.JSONB `gorm:"column:admission_response;type:jsonb"`
	RequestID         string           `gorm:"column:request_id"`
}

func (projectCopyJobRecord) TableName() string { return "workspace.project_copy_job" }

type projectCopyCommandRecord struct {
	ID            uuid.UUID        `gorm:"column:id;primaryKey"`
	CopyJobID     uuid.UUID        `gorm:"column:copy_job_id"`
	ActorID       uuid.UUID        `gorm:"column:actor_id"`
	IdemKey       uuid.UUID        `gorm:"column:idem_key"`
	RequestSHA256 string           `gorm:"column:request_sha256"`
	ResponseBody  platformdb.JSONB `gorm:"column:response_body;type:jsonb"`
}

func (projectCopyCommandRecord) TableName() string { return "workspace.project_copy_command" }

type projectFolderRecord struct {
	ID             uuid.UUID  `gorm:"column:id;primaryKey"`
	OrgID          uuid.UUID  `gorm:"column:org_id"`
	OwnerScopeID   uuid.UUID  `gorm:"column:owner_scope_id"`
	ActorID        uuid.UUID  `gorm:"column:actor_id"`
	Name           string     `gorm:"column:name"`
	CoverProjectID *uuid.UUID `gorm:"column:cover_project_id"`
	CoverAssetID   *uuid.UUID `gorm:"column:cover_asset_id"`
	CreateTime     time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime     time.Time  `gorm:"column:update_time;autoUpdateTime:false"`
}

func (projectFolderRecord) TableName() string { return "workspace.project_folder" }

type projectFolderPlacementRecord struct {
	OrgID        uuid.UUID  `gorm:"column:org_id"`
	OwnerScopeID uuid.UUID  `gorm:"column:owner_scope_id"`
	ActorID      uuid.UUID  `gorm:"column:actor_id"`
	ProjectID    uuid.UUID  `gorm:"column:project_id"`
	FolderID     *uuid.UUID `gorm:"column:folder_id"`
	Revision     int64      `gorm:"column:revision"`
	CreateTime   time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime   time.Time  `gorm:"column:update_time;autoUpdateTime:false"`
}

func (projectFolderPlacementRecord) TableName() string { return "workspace.project_folder_placement" }

type projectFolderCommandRecord struct {
	ID            uuid.UUID        `gorm:"column:id;primaryKey"`
	OrgID         uuid.UUID        `gorm:"column:org_id"`
	OwnerScopeID  uuid.UUID        `gorm:"column:owner_scope_id"`
	ActorID       uuid.UUID        `gorm:"column:actor_id"`
	IdemKey       uuid.UUID        `gorm:"column:idem_key"`
	Action        string           `gorm:"column:action"`
	RequestSHA256 string           `gorm:"column:request_sha256"`
	ResponseBody  platformdb.JSONB `gorm:"column:response_body;type:jsonb"`
	CreateTime    time.Time        `gorm:"column:create_time;autoCreateTime:false"`
}

func (projectFolderCommandRecord) TableName() string { return "workspace.project_folder_command" }

type projectMemoryRevisionRecord struct {
	ID          uuid.UUID  `gorm:"column:id;primaryKey"`
	ProjectID   uuid.UUID  `gorm:"column:project_id"`
	ShotID      *uuid.UUID `gorm:"column:shot_id"`
	Key         string     `gorm:"column:key"`
	Revision    int64      `gorm:"column:revision"`
	Statement   string     `gorm:"column:statement"`
	Withdrawn   bool       `gorm:"column:withdrawn"`
	ConfirmedBy uuid.UUID  `gorm:"column:confirmed_by"`
	ConfirmedAt time.Time  `gorm:"column:confirmed_at"`
	RequestID   uuid.UUID  `gorm:"column:request_id"`
}

func (projectMemoryRevisionRecord) TableName() string { return "workspace.project_memory_revision" }

type productBriefRecord struct {
	ID             uuid.UUID        `gorm:"column:id;primaryKey"`
	ProjectID      uuid.UUID        `gorm:"column:project_id"`
	ActorID        uuid.UUID        `gorm:"column:actor_id"`
	SKU            string           `gorm:"column:sku"`
	Name           string           `gorm:"column:name"`
	BrandColor     string           `gorm:"column:brand_color"`
	Packaging      string           `gorm:"column:packaging"`
	ApprovedClaims platformdb.JSONB `gorm:"column:approved_claims;type:jsonb"`
}

func (productBriefRecord) TableName() string { return "workspace.product_brief" }

type productPlacementRecord struct {
	ID            uuid.UUID `gorm:"column:id;primaryKey"`
	BriefID       uuid.UUID `gorm:"column:brief_id"`
	ProjectID     uuid.UUID `gorm:"column:project_id"`
	ActorID       uuid.UUID `gorm:"column:actor_id"`
	ImageID       uuid.UUID `gorm:"column:image_id"`
	ImageRevision int64     `gorm:"column:image_revision"`
	ImageSHA256   string    `gorm:"column:image_sha256"`
	InputHash     string    `gorm:"column:input_hash"`
}

func (productPlacementRecord) TableName() string { return "workspace.product_placement" }

type stylePresetRecord struct {
	ID                uuid.UUID   `gorm:"column:id;primaryKey"`
	OrgID             uuid.UUID   `gorm:"column:org_id"`
	OwnerScopeID      uuid.UUID   `gorm:"column:owner_scope_id"`
	OwnerUserID       *uuid.UUID  `gorm:"column:owner_user_id"`
	ProjectID         *uuid.UUID  `gorm:"column:project_id"`
	LibraryCategory   *string     `gorm:"column:library_category"`
	Name              string      `gorm:"column:name"`
	StyleType         string      `gorm:"column:style_type"`
	StyleSubtype      *string     `gorm:"column:style_subtype"`
	PromptFragment    string      `gorm:"column:prompt_fragment"`
	NegativePrompt    string      `gorm:"column:negative_prompt"`
	ReferenceAssetIDs pgUUIDArray `gorm:"column:reference_asset_ids;type:uuid[]"`
}

func (stylePresetRecord) TableName() string { return "workspace.style_preset" }

type stylePresetReferenceRecord struct {
	PresetID uuid.UUID `gorm:"column:preset_id"`
	AssetID  uuid.UUID `gorm:"column:asset_id"`
}

func (stylePresetReferenceRecord) TableName() string { return "workspace.style_preset_reference" }

type stylePresetCommandRecord struct {
	ActorID       uuid.UUID        `gorm:"column:actor_id"`
	IdemKey       uuid.UUID        `gorm:"column:idem_key"`
	OrgID         uuid.UUID        `gorm:"column:org_id"`
	OwnerScopeID  uuid.UUID        `gorm:"column:owner_scope_id"`
	PresetID      uuid.UUID        `gorm:"column:preset_id"`
	Action        string           `gorm:"column:action"`
	RequestSHA256 string           `gorm:"column:request_sha256"`
	ResponseBody  platformdb.JSONB `gorm:"column:response_body;type:jsonb"`
}

func (stylePresetCommandRecord) TableName() string { return "workspace.style_preset_command" }

type organizationRecord struct {
	ID         uuid.UUID `gorm:"column:id;primaryKey"`
	Name       string    `gorm:"column:name"`
	CreateTime time.Time `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime time.Time `gorm:"column:update_time;autoUpdateTime:false"`
}

func (organizationRecord) TableName() string { return "workspace.organization" }

type teamRecord struct {
	ID            uuid.UUID  `gorm:"column:id;primaryKey"`
	Name          string     `gorm:"column:name"`
	CreatedBy     uuid.UUID  `gorm:"column:created_by"`
	CreateTime    time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime    time.Time  `gorm:"column:update_time;autoUpdateTime:false"`
	AvatarAssetID *uuid.UUID `gorm:"column:avatar_asset_id"`
}

func (teamRecord) TableName() string { return "workspace.team" }

type teamMemberRecord struct {
	TeamID     uuid.UUID  `gorm:"column:team_id"`
	UserID     uuid.UUID  `gorm:"column:user_id"`
	Role       string     `gorm:"column:role"`
	Status     string     `gorm:"column:status"`
	JoinedAt   time.Time  `gorm:"column:joined_at"`
	JoinedBy   *uuid.UUID `gorm:"column:joined_by"`
	Source     string     `gorm:"column:source"`
	CreateTime time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	UpdateTime time.Time  `gorm:"column:update_time;autoUpdateTime:false"`
}

func (teamMemberRecord) TableName() string { return "workspace.team_member" }

type creationScopeRecord struct {
	ID              uuid.UUID `gorm:"column:id;primaryKey"`
	Kind            string    `gorm:"column:kind"`
	TeamID          uuid.UUID `gorm:"column:team_id"`
	PhysicalScopeID uuid.UUID `gorm:"column:physical_scope_id"`
}

func (creationScopeRecord) TableName() string { return "workspace.creation_scope" }
