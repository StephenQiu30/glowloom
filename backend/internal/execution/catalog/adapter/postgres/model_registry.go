package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type modelProfileInsertRow struct {
	ID          uuid.UUID `gorm:"column:id"`
	ModelKey    string    `gorm:"column:model_key"`
	ProviderID  uuid.UUID `gorm:"column:provider_id"`
	Capability  string    `gorm:"column:capability"`
	DisplayName string    `gorm:"column:display_name"`
}

func (modelProfileInsertRow) TableName() string { return "catalog.model_profile" }

var (
	// ErrCapabilityKeyExists means the stable capability key is already used.
	ErrCapabilityKeyExists = errors.New("capability key already exists")
	// ErrModelKeyExists means the stable model key is already used.
	ErrModelKeyExists = application.ErrModelKeyExists
	// ErrModelNotFound means no non-deleted model has the requested ID.
	ErrModelNotFound = application.ErrModelNotFound
	// ErrModelSourceUnavailable means the provider or capability was deleted.
	ErrModelSourceUnavailable = application.ErrModelSourceUnavailable
	// ErrModelVersionConflict means the next model version number was not supplied.
	ErrModelVersionConflict = application.ErrModelVersionConflict
	// ErrPriceVersionConflict means the next price version number was not supplied.
	ErrPriceVersionConflict = application.ErrPriceVersionConflict
)

// CreateCapabilityForAdmin adds a platform capability after checking the live administrator.
func (s *Store) CreateCapabilityForAdmin(ctx context.Context, actor identityapp.Principal, capability domain.Capability) error {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || capability.Validate() != nil {
		return domain.ErrInvalidCapability
	}
	modes, err := json.Marshal(capability.Modes)
	if err != nil {
		return fmt.Errorf("encode capability modes: %w", err)
	}
	roles, err := json.Marshal(append([]string{}, capability.InputRoles...))
	if err != nil {
		return fmt.Errorf("encode capability input roles: %w", err)
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		result := tx.Table("catalog.capability").Create(map[string]any{
			"id":          capability.ID,
			"key":         capability.Key,
			"output_type": string(capability.OutputType),
			"modes":       gorm.Expr("ARRAY(SELECT jsonb_array_elements_text(?::jsonb))", string(modes)),
			"input_roles": gorm.Expr("ARRAY(SELECT jsonb_array_elements_text(?::jsonb))", string(roles)),
		})
		if isUniqueViolation(result.Error, "capability_key_key") {
			return ErrCapabilityKeyExists
		}
		if result.Error != nil {
			return fmt.Errorf("insert capability: %w", result.Error)
		}
		return requireOneRow(result, "insert capability")
	})
}

// CreateModelForAdmin registers a disabled model with an initial revision.
func (s *Store) CreateModelForAdmin(ctx context.Context, actor identityapp.Principal, model domain.ModelProfile) error {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil ||
		model.Validate() != nil || model.Status != domain.ModelDisabled ||
		model.CurrentVersionID != uuid.Nil || model.Revision != 1 {
		return domain.ErrInvalidModel
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		return createModelInTx(tx, model)
	})
}

func createModelInTx(tx *gorm.DB, model domain.ModelProfile) error {
	var providerFound int
	pRes := tx.Table("catalog.provider").
		Select("1").
		Where("id = ? AND status <> 'archived' AND NOT is_delete", model.ProviderID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&providerFound)
	if pRes.Error != nil {
		return fmt.Errorf("check provider for model: %w", pRes.Error)
	}
	var capFound int64
	if err := tx.Table("catalog.capability").
		Where("key = ? AND NOT is_delete", model.Capability).
		Limit(1).
		Count(&capFound).Error; err != nil {
		return fmt.Errorf("check capability for model: %w", err)
	}
	if pRes.RowsAffected != 1 || capFound == 0 {
		return ErrModelSourceUnavailable
	}
	result := tx.Create(&modelProfileInsertRow{
		ID:          model.ID,
		ModelKey:    model.Key,
		ProviderID:  model.ProviderID,
		Capability:  model.Capability,
		DisplayName: model.DisplayName,
	})
	if isUniqueViolation(result.Error, "model_profile_model_key_key") {
		return ErrModelKeyExists
	}
	if result.Error != nil {
		return fmt.Errorf("insert model profile: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return ErrModelSourceUnavailable
	}
	return nil
}

// FindModelForAdmin checks live rights before reading a model identity and status.
func (s *Store) FindModelForAdmin(ctx context.Context, actor identityapp.Principal, modelID uuid.UUID) (domain.ModelProfile, error) {
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || modelID == uuid.Nil {
		return domain.ModelProfile{}, ErrModelNotFound
	}
	var model domain.ModelProfile
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var row modelProfileRow
		result := tx.Table("catalog.model_profile").
			Select("id, model_key, provider_id, capability, display_name, status, current_version_id, revision, create_time, update_time").
			Where("id = ? AND NOT is_delete", modelID).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("read model profile: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrModelNotFound
		}
		model = row.model()
		return nil
	})
	if err != nil {
		return domain.ModelProfile{}, fmt.Errorf("find model as administrator: %w", err)
	}
	return model, nil
}

// appendModelVersionInTx is only called by the audited publication transaction.
func appendModelVersionInTx(tx *gorm.DB, version domain.ModelVersion, expectedRevision int64) error {
	if err := validatePinnedModelVersion(tx, version); err != nil {
		return err
	}
	modes, err := json.Marshal(version.Modes)
	if err != nil {
		return fmt.Errorf("encode model modes: %w", err)
	}
	var limits struct {
		Roles map[string]json.RawMessage `json:"roles"`
	}
	if err := json.Unmarshal(version.Limits, &limits); err != nil {
		return domain.ErrInvalidModelVersion
	}
	roleNames := make([]string, 0, len(limits.Roles))
	for name := range limits.Roles {
		switch name {
		case "_total_images", "_total_videos", "_total_audios":
		default:
			roleNames = append(roleNames, name)
		}
	}
	roles, err := json.Marshal(roleNames)
	if err != nil {
		return fmt.Errorf("encode model input roles: %w", err)
	}
	row, err := lockModelProfile(tx, version.ModelID)
	if err != nil {
		return err
	}
	model := row.model()
	if err := model.AttachVersion(version, expectedRevision); err != nil {
		return err
	}
	var count int64
	if err := tx.Table("catalog.model_profile_version").
		Where("model_profile_id = ?", version.ModelID).
		Count(&count).Error; err != nil {
		return fmt.Errorf("count model versions: %w", err)
	}
	if int64(version.VersionNo) != count+1 {
		return ErrModelVersionConflict
	}
	var supported struct {
		ModesSupported bool
		RolesSupported bool
	}
	check := tx.Table("catalog.capability AS c").
		Select("ARRAY(SELECT jsonb_array_elements_text(?::jsonb)) <@ c.modes AS modes_supported, ARRAY(SELECT jsonb_array_elements_text(?::jsonb)) <@ c.input_roles AS roles_supported", string(modes), string(roles)).
		Joins("JOIN catalog.provider AS p ON p.id = ? AND NOT p.is_delete", row.ProviderID).
		Where("c.key = ? AND NOT c.is_delete", row.Capability).
		Scan(&supported)
	if check.Error != nil {
		return fmt.Errorf("check model capabilities: %w", check.Error)
	}
	if check.RowsAffected != 1 {
		return ErrModelSourceUnavailable
	}
	if !supported.ModesSupported || !supported.RolesSupported {
		return domain.ErrInvalidModelVersion
	}
	result := tx.Table("catalog.model_profile_version").Create(map[string]any{
		"id":                version.ID,
		"model_profile_id":  version.ModelID,
		"version_no":        version.VersionNo,
		"provider_model_id": version.ProviderModelID,
		"modes":             gorm.Expr("ARRAY(SELECT jsonb_array_elements_text(?::jsonb))", string(modes)),
		"limits":            platformdb.JSONB(version.Limits),
		"param_schema":      platformdb.JSONB(version.ParamSchema),
		"supports_query":    version.SupportsQuery,
		"supports_cancel":   version.SupportsCancel,
		"supports_callback": version.SupportsCallback,
		"expected_max_ms":   version.ExpectedMaxMS,
		"moderation":        string(version.Moderation),
		"queue":             version.Queue,
		"create_by":         version.CreateBy,
	})
	if isUniqueViolation(result.Error, "uq_model_profile_version") {
		return ErrModelVersionConflict
	}
	if result.Error != nil {
		return fmt.Errorf("insert model version: %w", result.Error)
	}
	if err := requireOneRow(result, "insert model version"); err != nil {
		return err
	}
	result = tx.Table("catalog.model_profile").
		Where("id = ? AND revision = ? AND NOT is_delete", version.ModelID, expectedRevision).
		Updates(map[string]any{
			"current_version_id": version.ID,
			"revision":           gorm.Expr("revision + 1"),
			"update_time":        gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("advance model version: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return domain.ErrModelRevisionConflict
	}
	return nil
}

// setModelStatusInTx only runs inside the audited status transaction.
func setModelStatusInTx(tx *gorm.DB, model domain.ModelProfile, status domain.ModelStatus, expectedRevision int64) error {
	modelID := model.ID
	if model.Revision != expectedRevision {
		return domain.ErrModelRevisionConflict
	}
	var publishable bool
	if status == domain.ModelActive && model.Status != domain.ModelArchived {
		// Real providers can only be activated through verified release publication.
		var adapter string
		if err := tx.Table("catalog.provider").
			Select("adapter_key").
			Where("id = ?", model.ProviderID).
			Scan(&adapter).Error; err != nil {
			return err
		}
		if domain.IsManagedCloud(adapter) {
			return application.ErrReleaseUnverified
		}
		if model.CurrentVersionID == uuid.Nil {
			return domain.ErrModelNotPublishable
		}
		var versionCount int64
		if err := tx.Table("catalog.model_profile_version").
			Where("id = ? AND model_profile_id = ? AND NOT is_delete", model.CurrentVersionID, modelID).
			Limit(1).
			Count(&versionCount).Error; err != nil {
			return fmt.Errorf("check model publication readiness: %w", err)
		}
		var priceCount int64
		if err := tx.Table("catalog.price_rule_version").
			Where("model_profile_id = ? AND effective_from <= now() AND NOT is_delete", modelID).
			Limit(1).
			Count(&priceCount).Error; err != nil {
			return fmt.Errorf("check model publication readiness: %w", err)
		}
		publishable = versionCount > 0 && priceCount > 0
	}
	if err := model.SetStatus(status, publishable); err != nil {
		return err
	}
	result := tx.Table("catalog.model_profile").
		Where("id = ? AND revision = ? AND NOT is_delete", modelID, expectedRevision).
		Updates(map[string]any{
			"status":      string(status),
			"revision":    gorm.Expr("revision + 1"),
			"update_time": gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("set model status: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return domain.ErrModelRevisionConflict
	}
	return nil
}

type modelProfileRow struct {
	ProviderAdapterKey  string
	ProviderLogoAssetID *uuid.UUID
	ID                  uuid.UUID
	ModelKey            string
	ProviderID          uuid.UUID
	Capability          string
	DisplayName         string
	Status              string
	CurrentVersionID    *uuid.UUID
	Revision            int64
	CreateTime          time.Time
	UpdateTime          time.Time
}

func (row modelProfileRow) model() domain.ModelProfile {
	model := domain.ModelProfile{
		ID: row.ID, Key: row.ModelKey, ProviderID: row.ProviderID,
		Capability: row.Capability, DisplayName: row.DisplayName,
		Status: domain.ModelStatus(row.Status), Revision: row.Revision,
		CreateTime: row.CreateTime, UpdateTime: row.UpdateTime,
	}
	if row.CurrentVersionID != nil {
		model.CurrentVersionID = *row.CurrentVersionID
	}
	return model
}

func lockModelProfile(tx *gorm.DB, modelID uuid.UUID) (modelProfileRow, error) {
	var row modelProfileRow
	result := adminModelQuery(tx).
		Where("m.id = ? AND NOT m.is_delete", modelID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&row)
	if result.Error != nil {
		return modelProfileRow{}, fmt.Errorf("lock model profile: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return modelProfileRow{}, ErrModelNotFound
	}
	return row, nil
}

func isUniqueViolation(err error, constraint string) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == constraint
}

func requireOneRow(result *gorm.DB, action string) error {
	if result.RowsAffected != 1 {
		return fmt.Errorf("%s: affected %d rows", action, result.RowsAffected)
	}
	return nil
}
