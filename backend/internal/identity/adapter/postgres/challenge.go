package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// EmailTransaction commits proofs, accounts and mail together.
func (s *Store) EmailTransaction(ctx context.Context, run func(application.EmailTx) error) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return run(&emailAuthTx{authTx: &authTx{db: tx, invitationTeams: s.invitationTeams}})
	})
}

// emailAuthTx writes the current security event contract. Legacy routes retain
// their old event adapter until the coordinated public-router cutover.
type emailAuthTx struct{ *authTx }

func (t *emailAuthTx) AppendAuthEvent(account uuid.UUID, action string, now time.Time) error {
	var target, actor *uuid.UUID
	if account != uuid.Nil {
		target = &account
		actor = &account
	}
	result := "success"
	switch action {
	case "registered":
		action = "account.registered"
	case "logged_in":
		action = "session.created"
	case "logged_out":
		action = "session.revoked"
	case "password_changed":
		action = "password.changed"
	case "login_failed":
		action = "authentication.failed"
		result = "failure"
		actor = nil
	default:
		return fmt.Errorf("unsupported email authentication event")
	}
	if err := t.db.Create(&securityEventRecord{
		ID:           uuid.New(),
		ActorID:      actor,
		TargetUserID: target,
		ScopeKind:    "self",
		Action:       action,
		Result:       result,
		CreatedAt:    now,
	}).Error; err != nil {
		return fmt.Errorf("append email security event: %w", err)
	}
	return nil
}

// RegistrationEnabled takes the governance lock before accounts and proofs.
func (t *authTx) RegistrationEnabled() (bool, error) {
	var enabled bool
	r := t.db.Table("identity.platform_settings").
		Select("registration_enabled").
		Where("singleton = ?", true).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&enabled)
	if r.Error != nil {
		return false, fmt.Errorf("lock registration settings: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return false, application.ErrRegistrationUnavailable
	}
	return enabled, nil
}

func (t *authTx) AccountByEmail(email string) (domain.User, error) {
	return t.account(`email_key=?`, email)
}

// EmailReserved includes deleted identities; deletion never releases the mailbox.
func (t *authTx) EmailReserved(email string) (bool, error) {
	var count int64
	if err := t.db.Table(`identity."user"`).Where("email_key = ?", email).Limit(1).Count(&count).Error; err != nil || count > 0 {
		return count > 0, err
	}
	if err := t.db.Table("identity.registration_preparation").Where("email_key = ?", email).Limit(1).Count(&count).Error; err != nil || count > 0 {
		return count > 0, err
	}
	if err := t.db.Table("identity.account_qualification_change").
		Where("action = ? AND outcome = ? AND candidate->>'NewEmail' = ?", "email_change", "pending", email).
		Limit(1).
		Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (t *authTx) Challenge(operation uuid.UUID, purpose string) (domain.EmailChallenge, error) {
	var c domain.EmailChallenge
	r := t.db.Table("identity.auth_challenge").
		Where("operation_id = ? AND purpose = ?", operation, purpose).
		Order("created_at DESC, id DESC").
		Limit(1).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&c)
	if r.Error != nil {
		return c, fmt.Errorf("lock email proof: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return c, application.ErrProofInvalid
	}
	return c, nil
}

func (t *authTx) InsertChallenge(c domain.EmailChallenge) error {
	if err := t.db.Create(&authChallengeRecord{
		ID:                 c.ID,
		OperationID:        c.OperationID,
		Purpose:            c.Purpose,
		EmailKey:           c.EmailKey,
		UserID:             c.UserID,
		EmailVersion:       c.EmailVersion,
		CredentialEpoch:    c.CredentialEpoch,
		ProofDigest:        c.ProofDigest,
		ProofKeyID:         c.ProofKeyID,
		FlowSecretDigest:   c.FlowSecretDigest,
		Attempts:           c.Attempts,
		ExpiresAt:          c.ExpiresAt,
		CreatedAt:          c.CreatedAt,
		InvitationID:       c.InvitationID,
		InvitationRevision: c.InvitationRevision,
	}).Error; err != nil {
		return fmt.Errorf("insert email proof: %w", err)
	}
	return nil
}

func (t *authTx) SaveChallenge(c domain.EmailChallenge) error {
	r := t.db.Table("identity.auth_challenge").
		Where("id = ?", c.ID).
		Updates(map[string]any{
			"attempts":    c.Attempts,
			"consumed_at": c.ConsumedAt,
			"revoked_at":  c.RevokedAt,
		})
	if r.Error != nil {
		return fmt.Errorf("update email proof: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return application.ErrProofInvalid
	}
	return nil
}

func (t *authTx) Budget(key string) (domain.EmailBudget, error) {
	if err := t.db.Clauses(clause.OnConflict{DoNothing: true}).Create(&emailBudgetRecord{BucketKey: key}).Error; err != nil {
		return domain.EmailBudget{}, fmt.Errorf("ensure email budget: %w", err)
	}
	var row struct{ Sent, Failed string }
	if err := t.db.Table("identity.email_budget").
		Select("array_to_json(sent_at)::text AS sent, array_to_json(failed_at)::text AS failed").
		Where("bucket_key = ?", key).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row).Error; err != nil {
		return domain.EmailBudget{}, fmt.Errorf("lock email budget: %w", err)
	}
	var b domain.EmailBudget
	if err := json.Unmarshal([]byte(row.Sent), &b.SentAt); err != nil {
		return b, err
	}
	if err := json.Unmarshal([]byte(row.Failed), &b.FailedAt); err != nil {
		return b, err
	}
	return b, nil
}

func (t *authTx) SaveBudget(key string, b domain.EmailBudget) error {
	if err := t.db.Table("identity.email_budget").
		Where("bucket_key = ?", key).
		Updates(map[string]any{
			"sent_at":   gorm.Expr("ARRAY(SELECT value::timestamptz FROM jsonb_array_elements_text(?::jsonb))", platformdb.MarshalJSONB(b.SentAt, "[]")),
			"failed_at": gorm.Expr("ARRAY(SELECT value::timestamptz FROM jsonb_array_elements_text(?::jsonb))", platformdb.MarshalJSONB(b.FailedAt, "[]")),
			"revision":  gorm.Expr("revision + 1"),
		}).Error; err != nil {
		return fmt.Errorf("save email budget: %w", err)
	}
	return nil
}

func (t *authTx) CreatePersonalAccount(u domain.User) error {
	if err := t.db.Create(&workspaceOrganizationRecord{
		ID:   u.OrgID,
		Name: "个人创作空间",
	}).Error; err != nil {
		return fmt.Errorf("insert personal storage scope: %w", err)
	}
	if err := t.insertVerifiedAccount(u); err != nil {
		return err
	}
	if err := t.db.Create(&creationScopeRecord{
		ID:              uuid.New(),
		Kind:            "personal",
		OwnerUserID:     u.ID,
		PhysicalScopeID: u.OrgID,
	}).Error; err != nil {
		return fmt.Errorf("insert personal creation scope: %w", err)
	}
	return nil
}

// insertVerifiedAccount writes only Identity facts after resource preparation.
func (t *authTx) insertVerifiedAccount(u domain.User) error {
	theme := u.Theme
	if theme == "" {
		theme = domain.DefaultTheme
	}
	if err := t.db.Create(&userInsertRecord{
		ID:                 u.ID,
		OrgID:              u.OrgID,
		LoginName:          u.LoginName,
		EmailKey:           u.Email,
		EmailVerifiedAt:    u.EmailVerifiedAt,
		EmailVersion:       u.EmailVersion,
		DisplayName:        u.DisplayName,
		Role:               "producer",
		PlatformRole:       "creator",
		PlatformEpoch:      1,
		Status:             "active",
		PasswordHash:       u.PasswordHash,
		MustChangePassword: false,
		PasswordChangedAt:  u.PasswordChangedAt,
		SessionEpoch:       1,
		Revision:           1,
		TermsVersion:       u.TermsVersion,
		TermsAcceptedAt:    u.TermsAcceptedAt,
		Theme:              theme,
	}).Error; err != nil {
		return fmt.Errorf("insert verified identity: %w", err)
	}
	return nil
}

func (t *authTx) EnqueueMail(m application.QueuedMail) error {
	if err := t.db.Create(&mailDeliveryRecord{
		EventID:            m.EventID,
		ChallengeID:        m.ChallengeID,
		Template:           m.Template,
		Recipient:          m.Recipient,
		EncryptedPayload:   m.EncryptedPayload,
		KeyID:              m.KeyID,
		NextAttemptAt:      m.CreatedAt,
		ExpiresAt:          m.ExpiresAt,
		CreatedAt:          m.CreatedAt,
		UpdatedAt:          m.CreatedAt,
		InvitationID:       m.InvitationID,
		InvitationRevision: m.InvitationRevision,
	}).Error; err != nil {
		return fmt.Errorf("enqueue identity mail: %w", err)
	}
	return nil
}

var _ application.EmailTx = (*authTx)(nil)

func (t *authTx) HasPlatformAdministrator() (bool, error) {
	var count int64
	err := t.db.Table(`identity."user"`).
		Where("platform_role = ? AND status = ? AND email_verified_at IS NOT NULL AND NOT is_delete", "platform_admin", "active").
		Limit(1).
		Count(&count).Error
	return count > 0, err
}

func (t *authTx) BindVerifiedAccount(u domain.User) error {
	r := t.db.Table(`identity."user"`).
		Where("id = ? AND email_key IS NULL AND status = ? AND revision = ?", u.ID, "active", u.Revision-1).
		Updates(map[string]any{
			"email_key":         u.Email,
			"email_verified_at": u.EmailVerifiedAt,
			"platform_role":     u.PlatformRole,
			"platform_epoch":    gorm.Expr("platform_epoch + 1"),
			"session_epoch":     u.SessionEpoch,
			"revision":          u.Revision,
			"update_time":       u.EmailVerifiedAt,
		})
	if r.Error != nil {
		return fmt.Errorf("bind verified legacy account: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return domain.ErrRevisionConflict
	}
	if err := t.db.Create(&creationScopeRecord{
		ID:              uuid.New(),
		Kind:            "personal",
		OwnerUserID:     u.ID,
		PhysicalScopeID: u.OrgID,
	}).Error; err != nil {
		return fmt.Errorf("create migrated personal scope: %w", err)
	}
	return t.db.Create(&securityEventRecord{
		ID:           uuid.New(),
		TargetUserID: &u.ID,
		ScopeKind:    "platform",
		Action:       "account.migrated",
		Result:       "success",
		Reason:       "operator verified legacy email",
		SafeDiff:     platformdb.MarshalJSONB(map[string]string{"platform_role": u.PlatformRole}, "{}"),
		CreatedAt:    u.EmailVerifiedAt,
	}).Error
}
