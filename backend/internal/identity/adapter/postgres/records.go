package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func (userRow) TableName() string { return `identity."user"` }

type userInsertRecord struct {
	ID                 uuid.UUID `gorm:"column:id"`
	OrgID              uuid.UUID `gorm:"column:org_id"`
	LoginName          string    `gorm:"column:login_name"`
	EmailKey           string    `gorm:"column:email_key"`
	EmailVerifiedAt    time.Time `gorm:"column:email_verified_at"`
	EmailVersion       int64     `gorm:"column:email_version"`
	DisplayName        string    `gorm:"column:display_name"`
	Role               string    `gorm:"column:role"`
	PlatformRole       string    `gorm:"column:platform_role"`
	PlatformEpoch      int64     `gorm:"column:platform_epoch"`
	Status             string    `gorm:"column:status"`
	PasswordHash       string    `gorm:"column:password_hash"`
	MustChangePassword bool      `gorm:"column:must_change_password"`
	PasswordChangedAt  time.Time `gorm:"column:password_changed_at"`
	SessionEpoch       int64     `gorm:"column:session_epoch"`
	Revision           int64     `gorm:"column:revision"`
	TermsVersion       string    `gorm:"column:terms_version"`
	TermsAcceptedAt    time.Time `gorm:"column:terms_accepted_at"`
	Theme              string    `gorm:"column:theme"`
}

func (userInsertRecord) TableName() string { return `identity."user"` }

type loginGuardRecord struct {
	LoginKey string `gorm:"column:login_key"`
}

func (loginGuardRecord) TableName() string { return "identity.login_guard" }

type userSessionRecord struct {
	ID                 uuid.UUID `gorm:"column:id"`
	AccountID          uuid.UUID `gorm:"column:account_id"`
	TokenHash          []byte    `gorm:"column:token_hash"`
	CredentialRevision int64     `gorm:"column:credential_revision"`
	CreatedAt          time.Time `gorm:"column:created_at"`
	LastActiveAt       time.Time `gorm:"column:last_active_at"`
	AbsoluteExpiresAt  time.Time `gorm:"column:absolute_expires_at"`
	Persistent         bool      `gorm:"column:persistent"`
	ProtocolVersion    int16     `gorm:"column:protocol_version"`
	IdleTimeoutSeconds int32     `gorm:"column:idle_timeout_seconds"`
	RefreshGeneration  int64     `gorm:"column:refresh_generation"`
}

func (userSessionRecord) TableName() string { return "identity.user_session" }

type sessionRefreshTokenRecord struct {
	ID          uuid.UUID `gorm:"column:id"`
	SessionID   uuid.UUID `gorm:"column:session_id"`
	Generation  int64     `gorm:"column:generation"`
	TokenDigest []byte    `gorm:"column:token_digest"`
	IssuedAt    time.Time `gorm:"column:issued_at"`
}

func (sessionRefreshTokenRecord) TableName() string { return "identity.session_refresh_token" }

type authEventRecord struct {
	ID        uuid.UUID  `gorm:"column:id"`
	AccountID *uuid.UUID `gorm:"column:account_id"`
	Action    string     `gorm:"column:action"`
	CreatedAt time.Time  `gorm:"column:created_at"`
}

func (authEventRecord) TableName() string { return "identity.auth_event" }

type securityEventRecord struct {
	ID           uuid.UUID        `gorm:"column:id"`
	ActorID      *uuid.UUID       `gorm:"column:actor_id"`
	TargetUserID *uuid.UUID       `gorm:"column:target_user_id"`
	TeamID       *uuid.UUID       `gorm:"column:team_id"`
	ScopeKind    string           `gorm:"column:scope_kind"`
	Action       string           `gorm:"column:action"`
	Result       string           `gorm:"column:result"`
	Reason       string           `gorm:"column:reason"`
	RequestID    string           `gorm:"column:request_id"`
	SafeDiff     platformdb.JSONB `gorm:"column:safe_diff"`
	CreatedAt    time.Time        `gorm:"column:created_at"`
}

func (securityEventRecord) TableName() string { return "identity.security_event" }

type authChallengeRecord struct {
	ID                 uuid.UUID  `gorm:"column:id"`
	OperationID        uuid.UUID  `gorm:"column:operation_id"`
	Purpose            string     `gorm:"column:purpose"`
	EmailKey           string     `gorm:"column:email_key"`
	UserID             *uuid.UUID `gorm:"column:user_id"`
	EmailVersion       *int64     `gorm:"column:email_version"`
	CredentialEpoch    *int64     `gorm:"column:credential_epoch"`
	ProofDigest        []byte     `gorm:"column:proof_digest"`
	ProofKeyID         string     `gorm:"column:proof_key_id"`
	FlowSecretDigest   []byte     `gorm:"column:flow_secret_digest"`
	Attempts           int        `gorm:"column:attempts"`
	ExpiresAt          time.Time  `gorm:"column:expires_at"`
	CreatedAt          time.Time  `gorm:"column:created_at"`
	InvitationID       *uuid.UUID `gorm:"column:invitation_id"`
	InvitationRevision *int64     `gorm:"column:invitation_revision"`
}

func (authChallengeRecord) TableName() string { return "identity.auth_challenge" }

type emailBudgetRecord struct {
	BucketKey string `gorm:"column:bucket_key"`
}

func (emailBudgetRecord) TableName() string { return "identity.email_budget" }

type mailDeliveryRecord struct {
	EventID            uuid.UUID  `gorm:"column:event_id"`
	ChallengeID        *uuid.UUID `gorm:"column:challenge_id"`
	Template           string     `gorm:"column:template"`
	Recipient          string     `gorm:"column:recipient"`
	EncryptedPayload   []byte     `gorm:"column:encrypted_payload"`
	KeyID              string     `gorm:"column:key_id"`
	NextAttemptAt      time.Time  `gorm:"column:next_attempt_at"`
	ExpiresAt          time.Time  `gorm:"column:expires_at"`
	CreatedAt          time.Time  `gorm:"column:created_at"`
	UpdatedAt          time.Time  `gorm:"column:updated_at"`
	InvitationID       *uuid.UUID `gorm:"column:invitation_id"`
	InvitationRevision *int64     `gorm:"column:invitation_revision"`
}

func (mailDeliveryRecord) TableName() string { return "identity.mail_delivery" }

type invitationRecord struct {
	ID                 uuid.UUID  `gorm:"column:id"`
	Kind               string     `gorm:"column:kind"`
	TeamID             *uuid.UUID `gorm:"column:team_id"`
	EmailKey           string     `gorm:"column:email_key"`
	TeamRole           *string    `gorm:"column:team_role"`
	InviterID          uuid.UUID  `gorm:"column:inviter_id"`
	Status             string     `gorm:"column:status"`
	TokenHash          []byte     `gorm:"column:token_hash"`
	ExpiresAt          time.Time  `gorm:"column:expires_at"`
	MembershipRevision *int64     `gorm:"column:membership_revision"`
	Revision           int64      `gorm:"column:revision"`
	CreatedAt          time.Time  `gorm:"column:created_at"`
	UpdatedAt          time.Time  `gorm:"column:updated_at"`
	PlatformIssued     bool       `gorm:"column:platform_issued"`
	CanvasID           *uuid.UUID `gorm:"column:canvas_id"`
	ProjectID          *uuid.UUID `gorm:"column:project_id"`
	ScopeID            *uuid.UUID `gorm:"column:scope_id"`
	LinkKeyID          *string    `gorm:"column:link_key_id"`
	LinkSecret         []byte     `gorm:"column:link_secret"`
}

func (invitationRecord) TableName() string { return "identity.invitation" }

type authorityProposalRecord struct {
	ID                      uuid.UUID  `gorm:"column:id"`
	Kind                    string     `gorm:"column:kind"`
	TeamID                  *uuid.UUID `gorm:"column:team_id"`
	SourceUserID            uuid.UUID  `gorm:"column:source_user_id"`
	TargetUserID            uuid.UUID  `gorm:"column:target_user_id"`
	Status                  string     `gorm:"column:status"`
	ExpiresAt               time.Time  `gorm:"column:expires_at"`
	Reason                  string     `gorm:"column:reason"`
	SourceAuthorityRevision int64      `gorm:"column:source_authority_revision"`
	TargetRevision          int64      `gorm:"column:target_revision"`
	TeamRevision            *int64     `gorm:"column:team_revision"`
	Revision                int64      `gorm:"column:revision"`
	CreatedAt               time.Time  `gorm:"column:created_at"`
	UpdatedAt               time.Time  `gorm:"column:updated_at"`
	TargetEmailVersion      int64      `gorm:"column:target_email_version"`
	TargetCredentialEpoch   int64      `gorm:"column:target_credential_epoch"`
}

func (authorityProposalRecord) TableName() string { return "identity.authority_proposal" }

type idempotencyRecord struct {
	ID           uuid.UUID        `gorm:"column:id"`
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	IdemKey      string           `gorm:"column:idem_key"`
	RequestHash  string           `gorm:"column:request_hash"`
	StatusCode   int              `gorm:"column:status_code"`
	ResponseBody platformdb.JSONB `gorm:"column:response_body"`
	ExpiresAt    time.Time        `gorm:"column:expires_at"`
	CreateTime   time.Time        `gorm:"column:create_time"`
	UpdateTime   time.Time        `gorm:"column:update_time"`
}

func (idempotencyRecord) TableName() string { return "infra.idempotency_record" }

type workspaceOrganizationRecord struct {
	ID   uuid.UUID `gorm:"column:id"`
	Name string    `gorm:"column:name"`
}

func (workspaceOrganizationRecord) TableName() string { return "workspace.organization" }

type creationScopeRecord struct {
	ID              uuid.UUID `gorm:"column:id"`
	Kind            string    `gorm:"column:kind"`
	OwnerUserID     uuid.UUID `gorm:"column:owner_user_id"`
	PhysicalScopeID uuid.UUID `gorm:"column:physical_scope_id"`
}

func (creationScopeRecord) TableName() string { return "workspace.creation_scope" }

type announcementRecord struct {
	ID        uuid.UUID        `gorm:"column:id"`
	Version   int64            `gorm:"column:version"`
	Draft     platformdb.JSONB `gorm:"column:draft"`
	CreatedBy uuid.UUID        `gorm:"column:created_by"`
	UpdatedBy uuid.UUID        `gorm:"column:updated_by"`
	CreatedAt time.Time        `gorm:"column:created_at"`
	UpdatedAt time.Time        `gorm:"column:updated_at"`
}

func (announcementRecord) TableName() string { return "identity.announcement" }

type announcementRevisionRecord struct {
	AnnouncementID uuid.UUID        `gorm:"column:announcement_id"`
	Revision       int64            `gorm:"column:revision"`
	Content        platformdb.JSONB `gorm:"column:content"`
	PublishedAt    time.Time        `gorm:"column:published_at"`
}

func (announcementRevisionRecord) TableName() string { return "identity.announcement_revision" }

type notificationCommandRecord struct {
	ActorID     uuid.UUID        `gorm:"column:actor_id"`
	CommandID   uuid.UUID        `gorm:"column:command_id"`
	Fingerprint string           `gorm:"column:fingerprint"`
	Response    platformdb.JSONB `gorm:"column:response"`
	CreatedAt   time.Time        `gorm:"column:created_at"`
}

func (notificationCommandRecord) TableName() string { return "identity.notification_command" }

type notificationAuditRecord struct {
	ID             uuid.UUID `gorm:"column:id"`
	AnnouncementID uuid.UUID `gorm:"column:announcement_id"`
	ActorID        uuid.UUID `gorm:"column:actor_id"`
	CommandID      uuid.UUID `gorm:"column:command_id"`
	Action         string    `gorm:"column:action"`
	Version        int64     `gorm:"column:version"`
	CreatedAt      time.Time `gorm:"column:created_at"`
}

func (notificationAuditRecord) TableName() string { return "identity.notification_audit" }

type notificationMailboxRecord struct {
	AccountID uuid.UUID `gorm:"column:account_id"`
	DataEpoch uuid.UUID `gorm:"column:data_epoch"`
}

func (notificationMailboxRecord) TableName() string { return "identity.notification_mailbox" }

type notificationInboxRecord struct {
	ID             uuid.UUID        `gorm:"column:id"`
	AccountID      uuid.UUID        `gorm:"column:account_id"`
	InboxSeq       *int64           `gorm:"column:inbox_seq"`
	AnnouncementID *uuid.UUID       `gorm:"column:announcement_id"`
	Revision       *int64           `gorm:"column:revision"`
	SourceKind     string           `gorm:"column:source_kind"`
	SourceID       *uuid.UUID       `gorm:"column:source_id"`
	SourceEventID  *uuid.UUID       `gorm:"column:source_event_id"`
	Category       string           `gorm:"column:category"`
	Content        platformdb.JSONB `gorm:"column:content"`
	OccurredAt     time.Time        `gorm:"column:occurred_at"`
}

func (notificationInboxRecord) TableName() string { return "identity.notification_inbox" }

type notificationDisplayReceiptRecord struct {
	AccountID      uuid.UUID  `gorm:"column:account_id"`
	AnnouncementID uuid.UUID  `gorm:"column:announcement_id"`
	Revision       int64      `gorm:"column:revision"`
	ScopeKey       string     `gorm:"column:scope_key"`
	ShownAt        *time.Time `gorm:"column:shown_at"`
	DismissedAt    *time.Time `gorm:"column:dismissed_at"`
}

func (notificationDisplayReceiptRecord) TableName() string {
	return "identity.notification_display_receipt"
}

func nullableString(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// lockTeamManagement acquires PostgreSQL's transaction-scoped advisory lock
// coordinating team-management and account-deletion duty checks.
// pg_advisory_xact_lock is a PostgreSQL-only primitive with no GORM builder equivalent.
func lockTeamManagement(tx *gorm.DB) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('creation.team_management',0))`).Error
}
