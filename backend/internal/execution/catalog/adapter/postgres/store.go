// Package postgres persists platform-level providers and encrypted credentials.
package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

var (
	// ErrProviderKeyExists means another provider already uses the stable key.
	ErrProviderKeyExists = application.ErrProviderKeyExists
	// ErrProviderNotFound means no non-deleted provider has the requested ID.
	ErrProviderNotFound = application.ErrProviderNotFound
	// ErrProviderUnavailable means a provider does not accept new credentials.
	ErrProviderUnavailable = application.ErrProviderUnavailable
	// ErrCredentialNotFound means no current credential matches the provider.
	ErrCredentialNotFound = application.ErrCredentialNotFound
	// ErrRevisionConflict means provider settings changed after they were read.
	ErrRevisionConflict = domain.ErrProviderRevisionConflict
)

// Store keeps the provider tables behind an explicitly injected database handle.
// Administrator authorization belongs to the application command or query.
type Store struct {
	db         *gorm.DB
	actors     ActorAccessFactory
	projects   ProjectAccessFactory
	checkUsage func(*gorm.DB) application.ProviderCheckUsageReader
}

// NewStore injects the database handle for catalog persistence.
func NewStore(db *gorm.DB) *Store { return &Store{db: db} }

func (s *Store) requireModelReadTransaction(ctx context.Context) (*gorm.DB, error) {
	if s == nil || s.db == nil {
		return nil, application.ErrInvalidModelCatalog
	}
	if _, ok := s.db.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return nil, application.ErrInvalidModelCatalog
	}
	return s.db.WithContext(ctx), nil
}

// CreateProvider inserts a provider with its initial revision.
func (s *Store) CreateProvider(ctx context.Context, provider domain.Provider) error {
	if err := provider.Validate(); err != nil {
		return err
	}
	if provider.Revision != 1 || provider.Status != domain.ProviderActive {
		return domain.ErrInvalidProvider
	}
	result := s.db.WithContext(ctx).Create(&providerInsertRow{
		ID:               provider.ID,
		Key:              provider.Key,
		Name:             provider.Name,
		AdapterKey:       provider.AdapterKey,
		Region:           string(provider.Region),
		Status:           string(provider.Status),
		ConcurrencyLimit: provider.ConcurrencyLimit,
		RateLimitPerMin:  provider.RateLimitPerMin,
	})
	if result.Error != nil {
		var pgErr *pgconn.PgError
		if errors.As(result.Error, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "provider_key_key" {
			return fmt.Errorf("create provider: %w", ErrProviderKeyExists)
		}
		return fmt.Errorf("create provider: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("create provider: inserted %d rows", result.RowsAffected)
	}
	return nil
}

// FindProvider reads a non-deleted provider by ID.
func (s *Store) FindProvider(ctx context.Context, providerID uuid.UUID) (domain.Provider, error) {
	if providerID == uuid.Nil {
		return domain.Provider{}, ErrProviderNotFound
	}
	var row providerRow
	result := s.db.WithContext(ctx).
		Table("catalog.provider").
		Select("id, logo_asset_id, current_config_version_id, key, name, adapter_key, region, status, concurrency_limit, quota_group, rate_limit_per_min, revision, create_time, update_time").
		Where("id = ? AND NOT is_delete", providerID).
		Scan(&row)
	if result.Error != nil {
		return domain.Provider{}, fmt.Errorf("find provider: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return domain.Provider{}, ErrProviderNotFound
	}
	return row.provider(), nil
}

// UpdateProvider changes operational limits and availability with optimistic locking.
func (s *Store) UpdateProvider(ctx context.Context, provider domain.Provider, expectedRevision int64) error {
	if err := provider.Validate(); err != nil {
		return err
	}
	if expectedRevision < 1 || provider.Revision != expectedRevision+1 {
		return domain.ErrInvalidProvider
	}
	result := s.db.WithContext(ctx).
		Table("catalog.provider").
		Where("id = ? AND revision = ? AND NOT is_delete", provider.ID, expectedRevision).
		Updates(map[string]any{
			"quota_group":        provider.QuotaGroup,
			"name":               provider.Name,
			"status":             string(provider.Status),
			"concurrency_limit":  provider.ConcurrencyLimit,
			"rate_limit_per_min": provider.RateLimitPerMin,
			"revision":           gorm.Expr("revision + 1"),
			"update_time":        gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("update provider: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return ErrRevisionConflict
	}
	return nil
}

// ReplaceCredential atomically disables the old active record and inserts a new one.
// Locking the provider row serializes concurrent replacements for one provider.
func (s *Store) ReplaceCredential(ctx context.Context, credential domain.Credential) error {
	if err := credential.Validate(); err != nil {
		return err
	}
	if credential.Status != domain.CredentialActive || credential.LastTestResult != "" {
		return domain.ErrInvalidCredential
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return replaceCredentialInTx(tx, credential)
	})
}

func replaceCredentialInTx(tx *gorm.DB, credential domain.Credential) error {
	if err := requireCredentialProvider(tx, credential.ProviderID); err != nil {
		return err
	}
	result := tx.Table("catalog.provider_credential").
		Where("provider_id = ? AND status = ? AND NOT is_delete", credential.ProviderID, "active").
		Updates(map[string]any{
			"status":      "draining",
			"update_time": gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("disable previous credential: %w", result.Error)
	}
	result = tx.Create(&credentialInsertRow{
		ID:         credential.ID,
		ProviderID: credential.ProviderID,
		Label:      credential.Label,
		Ciphertext: credential.Ciphertext,
		KeyID:      credential.KeyID,
		Last4:      credential.Last4,
		Status:     "active",
	})
	if result.Error != nil {
		return fmt.Errorf("insert encrypted credential: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert encrypted credential: inserted %d rows", result.RowsAffected)
	}
	return nil
}

// FindActiveCredential returns only the current credential of an active provider.
func (s *Store) FindActiveCredential(ctx context.Context, providerID uuid.UUID) (domain.Credential, error) {
	if providerID == uuid.Nil {
		return domain.Credential{}, ErrCredentialNotFound
	}
	var row credentialRow
	result := s.db.WithContext(ctx).
		Table("catalog.provider_credential AS c").
		Select("c.id, c.provider_id, c.label, c.ciphertext, c.key_id, c.last4, c.status, c.last_tested_at, c.last_test_result, c.create_time, c.update_time").
		Joins("JOIN catalog.provider AS p ON p.id = c.provider_id").
		Where("c.provider_id = ? AND c.status = ? AND NOT c.is_delete AND p.status = ? AND NOT p.is_delete", providerID, "active", "active").
		Scan(&row)
	if result.Error != nil {
		return domain.Credential{}, fmt.Errorf("find active credential: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return domain.Credential{}, ErrCredentialNotFound
	}
	return row.credential(), nil
}

// DisableCredential stops new use of one current credential without deleting it.
func (s *Store) DisableCredential(ctx context.Context, providerID, credentialID uuid.UUID) error {
	if providerID == uuid.Nil || credentialID == uuid.Nil {
		return ErrCredentialNotFound
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var locked int
		result := tx.Table("catalog.provider").
			Select("1").
			Where("id = ? AND NOT is_delete", providerID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&locked)
		if result.Error != nil {
			return fmt.Errorf("lock provider for credential disable: %w", result.Error)
		}
		if result.RowsAffected == 0 {
			return ErrProviderNotFound
		}
		result = tx.Table("catalog.provider_credential").
			Where("id = ? AND provider_id = ? AND status = ? AND NOT is_delete", credentialID, providerID, "active").
			Updates(map[string]any{
				"status":      "disabled",
				"update_time": gorm.Expr("now()"),
			})
		if result.Error != nil {
			return fmt.Errorf("disable credential: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrCredentialNotFound
		}
		return nil
	})
}

type providerInsertRow struct {
	ID               uuid.UUID  `gorm:"column:id"`
	Key              string     `gorm:"column:key"`
	Name             string     `gorm:"column:name"`
	AdapterKey       string     `gorm:"column:adapter_key"`
	Region           string     `gorm:"column:region"`
	Status           string     `gorm:"column:status"`
	ConcurrencyLimit int        `gorm:"column:concurrency_limit"`
	RateLimitPerMin  int        `gorm:"column:rate_limit_per_min"`
	LogoAssetID      *uuid.UUID `gorm:"column:logo_asset_id"`
}

func (providerInsertRow) TableName() string { return "catalog.provider" }

type credentialInsertRow struct {
	ID         uuid.UUID `gorm:"column:id"`
	ProviderID uuid.UUID `gorm:"column:provider_id"`
	Label      string    `gorm:"column:label"`
	Ciphertext []byte    `gorm:"column:ciphertext"`
	KeyID      string    `gorm:"column:key_id"`
	Last4      string    `gorm:"column:last4"`
	Status     string    `gorm:"column:status"`
}

func (credentialInsertRow) TableName() string { return "catalog.provider_credential" }

type providerRow struct {
	LogoAssetID            *uuid.UUID
	CurrentConfigVersionID uuid.UUID
	ID                     uuid.UUID
	Key                    string
	Name                   string
	AdapterKey             string
	Region                 string
	Status                 string
	ConcurrencyLimit       int
	QuotaGroup             string
	RateLimitPerMin        int
	Revision               int64
	CreateTime             time.Time
	UpdateTime             time.Time
}

func (row providerRow) provider() domain.Provider {
	return domain.Provider{
		LogoAssetID: row.LogoAssetID, ID: row.ID, CurrentConfigVersionID: row.CurrentConfigVersionID, Key: row.Key, Name: row.Name, AdapterKey: row.AdapterKey,
		Region: domain.Region(row.Region), Status: domain.ProviderStatus(row.Status),
		ConcurrencyLimit: row.ConcurrencyLimit, QuotaGroup: row.QuotaGroup, RateLimitPerMin: row.RateLimitPerMin,
		Revision: row.Revision, CreateTime: row.CreateTime, UpdateTime: row.UpdateTime,
	}
}

type credentialRow struct {
	ID             uuid.UUID
	ProviderID     uuid.UUID
	Label          string
	Ciphertext     []byte
	KeyID          string
	Last4          string
	Status         string
	LastTestedAt   *time.Time
	LastTestResult *string
	CreateTime     time.Time
	UpdateTime     time.Time
}

func (row credentialRow) credential() domain.Credential {
	credential := domain.Credential{
		ID: row.ID, ProviderID: row.ProviderID, Label: row.Label,
		Ciphertext: row.Ciphertext, KeyID: row.KeyID, Last4: row.Last4,
		Status:     domain.CredentialStatus(row.Status),
		CreateTime: row.CreateTime, UpdateTime: row.UpdateTime,
	}
	if row.LastTestedAt != nil {
		credential.LastTestedAt = *row.LastTestedAt
	}
	if row.LastTestResult != nil {
		credential.LastTestResult = domain.TestResult(*row.LastTestResult)
	}
	return credential
}

// requireCredentialProvider permits onboarding while disabled, but never a
// preset emergency stop. Lock order matches configuration and dispatch changes.
func requireCredentialProvider(tx *gorm.DB, providerID uuid.UUID) error {
	var preset struct {
		ID                uuid.UUID
		EmergencyDisabled bool
	}
	result := tx.Table("catalog.provider AS p").
		Select("preset.id, preset.emergency_disabled").
		Joins("JOIN catalog.provider_config_version AS c ON c.id = p.current_config_version_id").
		Joins("JOIN catalog.provider_preset_version AS v ON v.id = c.preset_version_id").
		Joins("JOIN catalog.provider_preset AS preset ON preset.id = v.preset_id").
		Where("p.id = ?", providerID).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "preset"}}).
		Scan(&preset)
	if result.Error != nil {
		return result.Error
	}
	if preset.EmergencyDisabled {
		return application.ErrPresetUnavailable
	}
	var provider struct {
		Status                 string
		CurrentConfigVersionID *uuid.UUID
	}
	result = tx.Table("catalog.provider").
		Select("status, current_config_version_id").
		Where("id = ? AND NOT is_delete", providerID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&provider)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrProviderNotFound
	}
	if provider.Status != "active" && provider.CurrentConfigVersionID == nil {
		return ErrProviderUnavailable
	}
	return nil
}

// ActorAccessFactory retains session locks in the catalog transaction.
type ActorAccessFactory func(*gorm.DB) application.ActorAccess

// ProjectAccessFactory supplies exact creation-scope model availability.
type ProjectAccessFactory func(*gorm.DB) application.ProjectAccess

// NewScopedStore injects current request and worker authority.
func NewScopedStore(db *gorm.DB, actors ActorAccessFactory, projects ProjectAccessFactory) *Store {
	return &Store{db: db, actors: actors, projects: projects}
}
func (s *Store) withDB(db *gorm.DB) *Store { bound := *s; bound.db = db; return &bound }

// WithCheckUsage injects shared generation/check capacity at the transaction boundary.
func (s *Store) WithCheckUsage(factory func(*gorm.DB) application.ProviderCheckUsageReader) *Store {
	bound := *s
	bound.checkUsage = factory
	return &bound
}
