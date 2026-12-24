package postgres

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type modelCandidateInsertRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	CheckID         uuid.UUID        `gorm:"column:check_id"`
	ProviderModelID string           `gorm:"column:provider_model_id"`
	DisplayName     string           `gorm:"column:display_name"`
	Capability      string           `gorm:"column:capability"`
	Metadata        platformdb.JSONB `gorm:"column:metadata;type:jsonb"`
}

func (modelCandidateInsertRow) TableName() string { return "catalog.model_candidate" }

func recordProviderCheck(tx *gorm.DB, observation application.CredentialTestObservation) error {
	if observation.AuthResult == "" {
		return nil
	} // Existing legacy test workflows have no pinned check.
	allowed := []string{"ok", "unknown", "unsupported", "unreachable", "auth_failed", "insufficient_balance", "rate_limited", "invalid_parameters", "not_found", "upstream_unavailable", "partial", "invalid_response", "insufficient_quota", "project_limit_exceeded", "organization_limit_exceeded", "ip_restricted", "region_restricted", "permission_denied"}
	if !slices.Contains(allowed, observation.AuthResult) || !slices.Contains(allowed, observation.AdapterResult) || !slices.Contains(allowed, observation.DiscoveryResult) || len(observation.Candidates) > 600 {
		return application.ErrInvalidCredentialTest
	}
	if !slices.Contains([]string{"", "completed", "accepted", "rejected", "unknown"}, observation.ModelResult) || len(observation.TaskID) > 256 {
		return application.ErrInvalidCredentialTest
	}
	status := "completed"
	if observation.AuthResult != "ok" && observation.AuthResult != "unsupported" {
		status = "failed"
	}
	r := tx.Table("catalog.provider_check").
		Where("id = ? AND provider_id = ? AND credential_id = ?", observation.TestID, observation.ProviderID, observation.CredentialID).
		Updates(map[string]any{
			"status":           status,
			"auth_result":      observation.AuthResult,
			"adapter_result":   observation.AdapterResult,
			"discovery_result": observation.DiscoveryResult,
			"completed_at":     observation.TestedAt,
			"model_result":     observation.ModelResult,
			"task_id":          observation.TaskID,
			"http_status":      observation.HTTPStatus,
			"elapsed_ms":       observation.ElapsedMS,
		})
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return application.ErrInvalidCredentialTest
	}
	querySub := tx.Table("catalog.provider_check AS query").
		Select("1").
		Where("query.id = ? AND query.kind = 'model_query' AND catalog.provider_check.id = query.parent_check_id AND catalog.provider_check.config_version_id = query.config_version_id AND catalog.provider_check.credential_id = query.credential_id AND catalog.provider_check.task_id = query.task_id", observation.TestID)
	if err := tx.Table("catalog.provider_check").
		Where("EXISTS (?)", querySub).
		Updates(map[string]any{
			"status":       status,
			"auth_result":  observation.AuthResult,
			"model_result": observation.ModelResult,
			"completed_at": observation.TestedAt,
		}).Error; err != nil {
		return err
	}
	for _, candidate := range observation.Candidates {
		supportedCapability := slices.Contains([]string{"text.generate", "image.generate", "video.generate"}, candidate.Capability)
		unclassifiedDiscovery := observation.Kind == "discovery" && candidate.Capability == ""
		if candidate.ProviderModelID == "" || len(candidate.ProviderModelID) > 256 || len(candidate.DisplayName) > 300 || len(candidate.Metadata) > 2048 || !json.Valid(candidate.Metadata) || !supportedCapability && !unclassifiedDiscovery {
			return application.ErrInvalidCredentialTest
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{
				{Name: "check_id"},
				{Name: "provider_model_id"},
				{Name: "capability"},
			},
			DoNothing: true,
		}).Create(&modelCandidateInsertRow{
			ID:              uuid.New(),
			CheckID:         observation.TestID,
			ProviderModelID: candidate.ProviderModelID,
			DisplayName:     candidate.DisplayName,
			Capability:      candidate.Capability,
			Metadata:        platformdb.JSONB(candidate.Metadata),
		}).Error; err != nil {
			return err
		}
	}
	return nil
}

func providerCheckQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("catalog.provider_check AS check_run").
		Joins("JOIN catalog.provider p ON p.id = check_run.provider_id").
		Joins("LEFT JOIN catalog.provider_credential credential ON credential.id = check_run.credential_id").
		Joins("LEFT JOIN catalog.model_profile model ON model.id = check_run.model_id")
}

// ReadProviderCheck returns safe evidence and bounded discovery candidates.
func (s *Store) ReadProviderCheck(ctx context.Context, actor identityapp.Principal, id uuid.UUID) (application.ProviderCheck, error) {
	var result application.ProviderCheck
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := requirePlatformCatalogAdmin(tx, s.actors, actor); err != nil {
			return err
		}
		r := providerCheckQuery(tx).
			Select(`check_run.*, check_run.create_time AS created_at,
				(p.current_config_version_id = check_run.config_version_id AND NOT p.is_delete AND
				(check_run.kind = 'reachability' OR (credential.status = 'active' AND NOT credential.is_delete)) AND
				(check_run.model_id IS NULL OR (model.current_version_id = check_run.model_version_id AND NOT model.is_delete))) AS current`).
			Where("check_run.id = ?", id).
			Scan(&result)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrProviderNotFound
		}
		var rows []struct {
			ProviderModelID, DisplayName, Capability string
			Metadata                                 platformdb.JSONB
		}
		if err := tx.Table("catalog.model_candidate").
			Select("provider_model_id, display_name, capability, metadata").
			Where("check_id = ?", id).
			Order("capability, provider_model_id").
			Limit(600).
			Scan(&rows).Error; err != nil {
			return err
		}
		result.Candidates = []application.ModelCandidate{}
		for _, row := range rows {
			result.Candidates = append(result.Candidates, application.ModelCandidate{ProviderModelID: row.ProviderModelID, DisplayName: row.DisplayName, Capability: row.Capability, Metadata: json.RawMessage(row.Metadata)})
		}
		return nil
	})
	return result, err
}

// FailProviderCheck closes only the exact worker-owned request without exposing errors.
func (s *Store) FailProviderCheck(ctx context.Context, id, actor, provider, credential uuid.UUID) error {
	return taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := tx.Table("catalog.provider_check").
			Where("id = ? AND actor_id = ? AND provider_id = ? AND credential_id IS NOT DISTINCT FROM NULLIF(?::uuid, '00000000-0000-0000-0000-000000000000'::uuid) AND status IN ('pending', 'running')", id, actor, provider, credential).
			Updates(map[string]any{
				"status":       "failed",
				"error_code":   "check_interrupted",
				"model_result": gorm.Expr("CASE WHEN kind = 'model_access' AND dispatch_started_at IS NOT NULL THEN 'unknown' ELSE model_result END"),
				"completed_at": gorm.Expr("now()"),
			}).Error; err != nil {
			return err
		}
		querySub := tx.Table("catalog.provider_check AS query").
			Select("1").
			Where("query.id = ? AND query.actor_id = ? AND query.provider_id = ? AND query.credential_id = ? AND query.kind = 'model_query' AND query.parent_check_id = catalog.provider_check.id", id, actor, provider, credential)
		return tx.Table("catalog.provider_check").
			Where("status = 'running' AND EXISTS (?)", querySub).
			Updates(map[string]any{
				"status":       "failed",
				"model_result": "unknown",
				"error_code":   "check_interrupted",
				"completed_at": gorm.Expr("now()"),
			}).Error
	})
}

// ListProviderChecks returns safe evidence; historical passes never become current.
func (s *Store) ListProviderChecks(ctx context.Context, actor identityapp.Principal, id uuid.UUID, offset int) (application.ProviderCheckPage, error) {
	page := application.ProviderCheckPage{Items: []application.ProviderCheck{}}
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		var found int
		r := tx.Table("catalog.provider").
			Select("1").
			Where("id = ? AND NOT is_delete", id).
			Scan(&found)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrProviderNotFound
		}
		err := providerCheckQuery(tx).
			Select(`check_run.*, check_run.create_time AS created_at,
				(p.current_config_version_id = check_run.config_version_id AND NOT p.is_delete AND
				(check_run.kind = 'reachability' OR (credential.status = 'active' AND NOT credential.is_delete)) AND
				(check_run.model_id IS NULL OR (model.current_version_id = check_run.model_version_id AND NOT model.is_delete))) AS current`).
			Where("check_run.provider_id = ?", id).
			Order("check_run.create_time DESC, check_run.id DESC").
			Limit(21).
			Offset(offset).
			Scan(&page.Items).Error
		if err := tx.Table("catalog.provider_check AS check_run").
			Select("DISTINCT ON (check_run.kind, check_run.model_id) check_run.*, check_run.create_time AS created_at, true AS current").
			Joins("JOIN catalog.provider p ON p.id = check_run.provider_id AND NOT p.is_delete AND p.current_config_version_id = check_run.config_version_id").
			Joins("LEFT JOIN catalog.provider_credential credential ON credential.id = check_run.credential_id").
			Joins("LEFT JOIN catalog.model_profile model ON model.id = check_run.model_id").
			Where("check_run.provider_id = ? AND (check_run.kind = 'reachability' OR (credential.status = 'active' AND NOT credential.is_delete)) AND (check_run.model_id IS NULL OR (model.current_version_id = check_run.model_version_id AND NOT model.is_delete))", id).
			Order("check_run.kind, check_run.model_id, check_run.create_time DESC, check_run.id DESC").
			Limit(70).
			Scan(&page.CurrentChecks).Error; err != nil {
			return err
		}
		if len(page.Items) > 20 {
			page.HasMore = true
			page.Items = page.Items[:20]
		}
		return err
	})
	return page, err
}

// EndProviderCheckTracking keeps unknown evidence unchanged and touches no budget.
func (s *Store) EndProviderCheckTracking(ctx context.Context, actor identityapp.Principal, id, request uuid.UUID, note string) (application.ProviderCheck, error) {
	note = strings.TrimSpace(note)
	if note == "" || len(note) > 1000 {
		return application.ProviderCheck{}, application.ErrInvalidCredentialTest
	}
	return catalogMutation(ctx, s.db, s.actors, actor, "provider.check.end_tracking", id, request, map[string]string{"note": note}, func(tx *gorm.DB) (application.ProviderCheck, error) {
		r := tx.Table("catalog.provider_check").
			Where("id = ? AND kind = 'model_access' AND model_result = 'unknown' AND status NOT IN ('pending', 'running') AND task_id = ''", id).
			Updates(map[string]any{
				"tracking_ended_at": gorm.Expr("COALESCE(tracking_ended_at, now())"),
				"tracking_note":     note,
			})
		if r.Error != nil {
			return application.ProviderCheck{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.ProviderCheck{}, application.ErrInvalidCredentialTest
		}
		return s.withDB(tx).ReadProviderCheck(ctx, actor, id)
	})
}

// ListProviderTestModels keeps formal release trials separate from light onboarding.
func (s *Store) ListProviderTestModels(ctx context.Context, actor identityapp.Principal, id uuid.UUID) ([]application.ProviderTestModel, error) {
	models := []application.ProviderTestModel{}
	err := taskruntime.Transaction(ctx, s.db, func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		return tx.Table("catalog.model_profile AS m").
			Select(`DISTINCT ON (m.id) m.id, m.current_version_id AS version_id, r.id AS release_id, m.display_name, v.provider_model_id, m.capability, m.status,
				(r.upstream_cost <> '{}'::jsonb OR m.candidate_snapshot IS NULL) AS requires_trial`).
			Joins("JOIN catalog.model_profile_version v ON v.id = m.current_version_id AND NOT v.is_delete").
			Joins("JOIN catalog.model_release r ON r.model_id = m.id AND r.model_version_id = v.id AND r.status IN ('draft', 'active')").
			Joins("JOIN catalog.provider p ON p.id = m.provider_id AND p.current_config_version_id = r.config_version_id AND NOT p.is_delete").
			Where("m.provider_id = ? AND m.status <> 'archived' AND NOT m.is_delete", id).
			Order("m.id, (r.id = m.active_release_id) DESC, r.create_time DESC").
			Limit(64).
			Scan(&models).Error
	})
	return models, err
}
