package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// PreviewProviderDeletion reads the current blockers and binds a deletion preview to their revisions.
func (s *Store) PreviewProviderDeletion(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (application.ProviderDeletionPreview, error) {
	var preview application.ProviderDeletionPreview
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var err error
		preview, err = providerDeletionPreview(tx, id, false)
		return err
	})
	return preview, err
}

// DeleteProvider rechecks the preview under locks and records an idempotent deletion receipt.
func (s *Store) DeleteProvider(ctx context.Context, actor identityapp.Principal, id uuid.UUID, input application.DeleteProviderInput) (application.DeletedProvider, error) {
	return catalogMutation(ctx, s.db, s.actors, actor, "provider.delete", id, input.RequestID, input, func(tx *gorm.DB) (application.DeletedProvider, error) {
		preview, err := providerDeletionPreview(tx, id, true)
		if err != nil {
			return application.DeletedProvider{}, err
		}
		if preview.BlockedReason != "" || preview.Token != input.Token {
			return application.DeletedProvider{}, domain.ErrProviderRevisionConflict
		}
		if err := tx.Table("catalog.model_profile").
			Where("provider_id = ? AND NOT is_delete", id).
			Updates(map[string]any{
				"is_delete":   true,
				"revision":    gorm.Expr("revision + 1"),
				"update_time": gorm.Expr("now()"),
			}).Error; err != nil {
			return application.DeletedProvider{}, err
		}
		if err := tx.Table("catalog.provider_credential").
			Where("provider_id = ? AND NOT is_delete AND status <> ?", id, "disabled").
			Updates(map[string]any{
				"status":      "disabled",
				"update_time": gorm.Expr("now()"),
			}).Error; err != nil {
			return application.DeletedProvider{}, err
		}
		if err := tx.Table("catalog.provider").
			Where("id = ?", id).
			Updates(map[string]any{
				"is_delete":   true,
				"revision":    gorm.Expr("revision + 1"),
				"update_time": gorm.Expr("now()"),
			}).Error; err != nil {
			return application.DeletedProvider{}, err
		}
		return application.DeletedProvider{ID: id}, nil
	})
}

func providerDeletionPreview(tx *gorm.DB, id uuid.UUID, write bool) (application.ProviderDeletionPreview, error) {
	preview := application.ProviderDeletionPreview{Drafts: []application.ProviderDeletionDraft{}}
	var provider struct {
		Status   domain.ProviderStatus
		Revision int64
	}
	providerQ := tx.Table("catalog.provider").
		Select("status, revision").
		Where("id = ? AND NOT is_delete", id)
	draftsQ := tx.Table("catalog.model_profile").
		Select("id, display_name AS name, revision").
		Where("provider_id = ? AND NOT is_delete", id).
		Order("id")
	if write {
		// Provider locks serialize model creation and credential/test writes.
		// Model locks serialize version, price and release writes.
		providerQ = providerQ.Clauses(clause.Locking{Strength: "UPDATE"})
		draftsQ = draftsQ.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	r := providerQ.Scan(&provider)
	if r.Error != nil {
		return preview, r.Error
	}
	if r.RowsAffected != 1 {
		return preview, application.ErrProviderNotFound
	}
	preview.Revision = provider.Revision
	if provider.Status != domain.ProviderDisabled && provider.Status != domain.ProviderArchived {
		preview.BlockedReason = "active"
		return preview, nil
	}
	var drafts []application.ProviderDeletionDraft
	if err := draftsQ.Scan(&drafts).Error; err != nil {
		return preview, err
	}

	hasTasks, err := hasProviderTaskReferences(tx, id)
	if err != nil {
		return preview, err
	}
	if hasTasks {
		preview.BlockedReason = "task_history"
		return preview, nil
	}
	hasChecks, err := hasProviderCheckReferences(tx, id)
	if err != nil {
		return preview, err
	}
	if hasChecks {
		preview.BlockedReason = "check_history"
		return preview, nil
	}
	hasModels, err := hasProviderModelReferences(tx, id)
	if err != nil {
		return preview, err
	}
	if hasModels {
		preview.BlockedReason = "model_reference"
		return preview, nil
	}
	if len(drafts) > 0 {
		preview.Drafts = drafts
	}
	data, err := json.Marshal(preview)
	if err != nil {
		return preview, err
	}
	hash := sha256.New()
	hash.Write(id[:])
	hash.Write(data)
	preview.Token = hex.EncodeToString(hash.Sum(nil))
	return preview, nil
}

func queryExists(q *gorm.DB) (bool, error) {
	var exists int
	r := q.Select("1").Limit(1).Scan(&exists)
	return r.RowsAffected > 0, r.Error
}

func hasProviderTaskReferences(tx *gorm.DB, providerID uuid.UUID) (bool, error) {
	checks := []*gorm.DB{
		tx.Table("operation.operation AS o").
			Joins("JOIN catalog.model_profile_version AS v ON v.id = o.model_profile_version_id").
			Joins("JOIN catalog.model_profile AS m ON m.id = v.model_profile_id").
			Where("m.provider_id = ?", providerID),
		tx.Table("operation.provider_binding AS b").
			Joins("JOIN catalog.model_release AS r ON r.id = b.release_id").
			Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
			Where("m.provider_id = ?", providerID),
		tx.Table("operation.provider_credential_binding AS b").
			Joins("JOIN catalog.provider_credential AS c ON c.id = b.credential_id").
			Where("c.provider_id = ?", providerID),
		tx.Table("operation.batch_launch").
			Where("provider_id = ?", providerID),
		tx.Table("subject.voice_job").
			Where("provider_id = ?", providerID),
	}
	for _, q := range checks {
		found, err := queryExists(q)
		if err != nil || found {
			return found, err
		}
	}
	return false, nil
}

func hasProviderCheckReferences(tx *gorm.DB, providerID uuid.UUID) (bool, error) {
	return queryExists(
		tx.Table("catalog.provider_check").
			Where(`provider_id = ? AND (status IN ('pending','running') OR
				(kind = 'model_access' AND (dispatch_started_at IS NOT NULL OR task_id <> '' OR model_result IN ('unknown','accepted'))))`, providerID),
	)
}

func hasProviderModelReferences(tx *gorm.DB, providerID uuid.UUID) (bool, error) {
	checks := []*gorm.DB{
		tx.Table("catalog.model_profile").
			Where("provider_id = ? AND (status = 'active' OR active_release_id IS NOT NULL OR (current_version_id IS NOT NULL AND candidate_snapshot IS NULL))", providerID),
		tx.Table("catalog.model_release AS r").
			Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
			Where("m.provider_id = ? AND (r.status <> 'draft' OR r.activated_at IS NOT NULL OR r.upstream_cost <> '{}'::jsonb)", providerID),
		tx.Table("workspace.project AS p").
			Joins("JOIN catalog.model_profile AS m ON p.default_models->>m.capability = m.model_key").
			Where("m.provider_id = ?", providerID),
		tx.Table("catalog.capability_default AS d").
			Joins("JOIN catalog.model_release AS r ON r.id = d.release_id").
			Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
			Where("m.provider_id = ?", providerID),
		tx.Table("catalog.model_validation AS v").
			Joins("JOIN catalog.model_release AS r ON r.id = v.release_id").
			Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
			Where("m.provider_id = ?", providerID),
	}
	for _, q := range checks {
		found, err := queryExists(q)
		if err != nil || found {
			return found, err
		}
	}
	return false, nil
}
