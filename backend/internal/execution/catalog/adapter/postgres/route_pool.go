package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ReadRoutePool returns the current configuration and compatible, verified alternatives.
func (s *Store) ReadRoutePool(ctx context.Context, actor identity.Principal, id uuid.UUID) (out application.RoutePool, err error) {
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if e := s.requirePlatformAdmin(tx, actor); e != nil {
			return e
		}
		var e error
		out, e = routePool(tx, id)
		return e
	})
	return
}

type routePoolVersion struct {
	ID       uuid.UUID
	Revision int
}

func readLatestRoutePool(tx *gorm.DB, releaseID uuid.UUID) (routePoolVersion, error) {
	var version routePoolVersion
	err := tx.Table("catalog.route_pool_version").
		Select("id, revision").
		Where("primary_release_id = ?", releaseID).
		Order("revision DESC").
		Limit(1).
		Scan(&version).Error
	return version, err
}

func routePool(tx *gorm.DB, id uuid.UUID) (application.RoutePool, error) {
	out := application.RoutePool{Backups: []uuid.UUID{}}
	version, err := readLatestRoutePool(tx, id)
	if err != nil {
		return out, err
	}
	out.Revision = version.Revision
	if version.ID != uuid.Nil {
		var members []struct{ ReleaseID uuid.UUID }
		if err := tx.Table("catalog.route_pool_member").
			Select("release_id").
			Where("version_id = ? AND priority > 0", version.ID).
			Order("priority").
			Scan(&members).Error; err != nil {
			return out, err
		}
		for _, m := range members {
			out.Backups = append(out.Backups, m.ReleaseID)
		}
	}
	lastJobs := tx.Table("operation.route_delivery AS d").
		Select("d.operation_id, d.release_id, d.created_at").
		Joins("JOIN operation.provider_binding AS original ON original.operation_id = d.operation_id AND original.release_id = ?", id).
		Order("d.created_at DESC").
		Limit(10)
	attempt1 := tx.Table("(?) AS j", lastJobs).
		Select("j.operation_id, j.created_at, 1 AS attempt, j.release_id, k.credential_id, CASE WHEN retry.operation_id IS NOT NULL THEN 'dial_not_sent' ELSE o.status END AS reason").
		Joins("JOIN operation.provider_credential_binding AS k ON k.operation_id = j.operation_id").
		Joins("JOIN operation.operation AS o ON o.id = j.operation_id").
		Joins("LEFT JOIN operation.route_retry AS retry ON retry.operation_id = j.operation_id")
	attempt2 := tx.Table("(?) AS j", lastJobs).
		Select("j.operation_id, j.created_at, 2 AS attempt, retry.release_id, retry.credential_id, o.status AS reason").
		Joins("JOIN operation.route_retry AS retry ON retry.operation_id = j.operation_id").
		Joins("JOIN operation.operation AS o ON o.id = j.operation_id")
	if err := tx.Table("(? UNION ALL ?) AS a", attempt1, attempt2).
		Select("a.operation_id, a.attempt, a.reason, p.name AS provider_name, k.last4 AS key_suffix").
		Joins("JOIN catalog.model_release AS r ON r.id = a.release_id").
		Joins("JOIN catalog.model_profile AS m ON m.id = r.model_id").
		Joins("JOIN catalog.provider AS p ON p.id = m.provider_id").
		Joins("JOIN catalog.provider_credential AS k ON k.id = a.credential_id").
		Order("a.created_at DESC, a.operation_id, a.attempt").
		Scan(&out.Recent).Error; err != nil {
		return out, err
	}
	var rows []struct {
		application.RouteOption `gorm:"embedded"`
		ModelID                 uuid.UUID
	}
	if err := tx.Table("catalog.route_pool_candidate AS c").
		Select("c.release_id, c.model_id, c.provider_name, c.provider_model_id, c.display_name").
		Joins("JOIN catalog.model_profile AS candidate ON candidate.id = c.model_id AND candidate.active_release_id = c.release_id").
		Joins("JOIN catalog.model_profile AS primary_model ON primary_model.active_release_id = c.primary_release_id").
		Where("c.primary_release_id = ? AND c.provider_id <> primary_model.provider_id AND EXISTS(SELECT 1 FROM catalog.model_release r JOIN catalog.model_profile_version mv ON mv.id = r.model_version_id WHERE r.id = c.primary_release_id AND COALESCE(mv.limits->>'provider_endpoint', '') = '')", id).
		Order("c.provider_name, c.release_id").
		Scan(&rows).Error; err != nil {
		return out, err
	}
	if len(rows) == 0 {
		return out, nil
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.ModelID)
	}
	available, err := readOwnModelAvailability(tx, ids)
	if err != nil {
		return out, err
	}
	for _, r := range rows {
		if available[r.ModelID].Available {
			out.Options = append(out.Options, r.RouteOption)
		}
	}
	return out, nil
}

// PublishRoutePool appends a complete immutable version with a single audit receipt.
func (s *Store) PublishRoutePool(ctx context.Context, actor identity.Principal, id uuid.UUID, in application.PoolPublication) (application.RoutePool, error) {
	if id == uuid.Nil || in.RequestID == uuid.Nil || in.ExpectedRevision < 0 || len(in.Backups) > 15 || len(in.Backups) > 0 && !in.Equivalent {
		return application.RoutePool{}, domain.ErrInvalidPreset
	}
	return catalogMutation(ctx, s.db, s.actors, actor, "route_pool.publish", id, in.RequestID, in, func(tx *gorm.DB) (application.RoutePool, error) {
		var primary struct{ ID uuid.UUID }
		r := tx.Table("catalog.model_release AS r").
			Select("r.id").
			Joins("JOIN catalog.model_profile AS m ON m.active_release_id = r.id").
			Where("r.id = ? AND r.status = 'active' AND m.status = 'active' AND NOT m.is_delete", id).
			Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "r"}}).
			Scan(&primary)
		if r.Error != nil {
			return application.RoutePool{}, r.Error
		}
		if primary.ID != id {
			return application.RoutePool{}, application.ErrReleaseUnverified
		}
		out, err := routePool(tx, id)
		if err != nil {
			return out, err
		}
		if out.Revision != in.ExpectedRevision {
			return out, application.ErrPresetConflict
		}
		allowed := map[uuid.UUID]bool{}
		for _, o := range out.Options {
			allowed[o.ReleaseID] = true
		}
		for _, b := range in.Backups {
			if !allowed[b] {
				return out, application.ErrReleaseUnverified
			}
			delete(allowed, b)
		}
		version := uuid.New()
		out.Revision++
		out.Backups = append([]uuid.UUID{}, in.Backups...)
		if err := tx.Create(&routePoolVersionInsertRow{
			ID:               version,
			PrimaryReleaseID: id,
			Revision:         out.Revision,
			CreatedBy:        actor.ID,
		}).Error; err != nil {
			return out, err
		}
		for priority, member := range append([]uuid.UUID{id}, in.Backups...) {
			if err := tx.Create(&routePoolMemberInsertRow{
				VersionID: version,
				ReleaseID: member,
				Priority:  priority,
			}).Error; err != nil {
				return out, err
			}
		}
		return out, nil
	})
}

// SetPoolKey admits or drains a credential on its original connection. New
// dispatches must still prove release- and mode-specific execution evidence.
func (s *Store) SetPoolKey(ctx context.Context, actor identity.Principal, providerID, keyID uuid.UUID, enabled bool, request uuid.UUID) (application.ProviderCredentialSummary, error) {
	if providerID == uuid.Nil || keyID == uuid.Nil || request == uuid.Nil {
		return application.ProviderCredentialSummary{}, domain.ErrInvalidPreset
	}
	input := struct {
		Provider uuid.UUID
		Enabled  bool
	}{providerID, enabled}
	return catalogMutation(ctx, s.db, s.actors, actor, "route_pool.key", keyID, request, input, func(tx *gorm.DB) (application.ProviderCredentialSummary, error) {
		var row credentialDisplayRow
		r := tx.Model(&row).
			Table("catalog.provider_credential").
			Clauses(clause.Returning{
				Columns: []clause.Column{
					{Name: "id"}, {Name: "provider_id"}, {Name: "label"}, {Name: "last4"},
					{Name: "status"}, {Name: "pool_enabled"}, {Name: "last_tested_at"},
					{Name: "last_test_result"}, {Name: "create_time"}, {Name: "update_time"},
				},
			}).
			Where(`provider_id = ? AND id = ? AND status = 'draining' AND NOT is_delete
				AND (NOT ? OR EXISTS(SELECT 1 FROM catalog.model_validation x WHERE x.credential_id = ? AND x.status = 'succeeded' AND x.evidence->>'kind' = 'real_provider'))`,
				providerID, keyID, enabled, keyID).
			Updates(map[string]any{
				"pool_enabled": enabled,
				"update_time":  gorm.Expr("now()"),
			})
		if r.Error != nil {
			return application.ProviderCredentialSummary{}, r.Error
		}
		if r.RowsAffected != 1 {
			return application.ProviderCredentialSummary{}, application.ErrReleaseUnverified
		}
		return *row.summary(), nil
	})
}

type routePoolVersionInsertRow struct {
	ID               uuid.UUID `gorm:"column:id"`
	PrimaryReleaseID uuid.UUID `gorm:"column:primary_release_id"`
	Revision         int       `gorm:"column:revision"`
	CreatedBy        uuid.UUID `gorm:"column:created_by"`
}

func (routePoolVersionInsertRow) TableName() string { return "catalog.route_pool_version" }

type routePoolMemberInsertRow struct {
	VersionID uuid.UUID `gorm:"column:version_id"`
	ReleaseID uuid.UUID `gorm:"column:release_id"`
	Priority  int       `gorm:"column:priority"`
}

func (routePoolMemberInsertRow) TableName() string { return "catalog.route_pool_member" }
