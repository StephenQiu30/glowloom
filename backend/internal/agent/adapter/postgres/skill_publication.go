package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	skill "github.com/StephenQiu30/glowloom-server/backend/internal/skill/domain"
)

// Authored methods stay out of the automatic catalog even after publication.
// The same immutable row is exposed by exact pin only. Superseding a version
// closes new admissions but leaves existing pins live until withdrawn.
const publicMethod = `published_at IS NOT NULL AND revoked_at IS NULL AND enabled`
const currentMethod = `metadata->>'current' = 'true'`
const methodProjection = privateSkillProjection + `,
 COALESCE(metadata->>'audience','private') AS source_kind,
 CASE WHEN revoked_at IS NOT NULL THEN 'withdrawn'
 WHEN published_at IS NULL THEN ''
 WHEN ` + currentMethod + ` THEN 'current' ELSE 'superseded' END AS publication`

func availableMethods(tx *gorm.DB, p identity.Principal, pid uuid.UUID, admission bool) *gorm.DB {
	visibility := publicMethod + ` AND ((metadata->>'audience'='marketplace' AND project_id IS NULL)
 OR (metadata->>'audience'='project' AND project_id=? AND org_id=? AND scope_id=?))`
	if admission {
		visibility += " AND " + currentMethod
	}
	return tx.Table(skillVersionTable).Where(`source_kind='private' AND
 ((owner_actor_id=? AND org_id=? AND scope_id=?) OR (`+visibility+`))`,
		p.ID, p.OrgID, p.ScopeID, pid, p.OrgID, p.ScopeID)
}

func listMethods(tx *gorm.DB, p identity.Principal, pid uuid.UUID, onlyEnabled bool, out *[]domain.SkillVersion) error {
	q := availableMethods(tx, p, pid, true).Select(methodProjection+`, (owner_actor_id=? AND org_id=? AND scope_id=?) AS owned,
 (project_id IS NOT NULL AND project_id<>?) AS other_project`, p.ID, p.OrgID, p.ScopeID, pid)
	if onlyEnabled {
		q = q.Where("enabled AND revoked_at IS NULL AND (published_at IS NULL OR " + currentMethod + ")")
	}
	return q.Order("owned DESC, name, version, skill_id").Limit(200).Find(out).Error
}

// ListPublicMethods exposes description and pins, never package data or author IDs.
func (s *Store) ListPublicMethods(ctx context.Context) ([]domain.SkillVersion, error) {
	out := []domain.SkillVersion{}
	err := s.db.WithContext(ctx).Table(skillVersionTable).Select(methodProjection).
		Where(`source_kind='private' AND project_id IS NULL AND metadata->>'audience'='marketplace'`).
		Where(publicMethod).Where(currentMethod).Order("name, skill_id").Limit(200).Find(&out).Error
	return out, err
}

type publicationRow struct {
	domain.SkillVersion `gorm:"embedded"`
	Body                string
	Resources           []byte
	ProjectID           *uuid.UUID
}

func (r publicationRow) validate() error {
	var files map[string][]byte
	if json.Unmarshal(r.Resources, &files) != nil {
		return domain.ErrInvalid
	}
	pkg, err := skill.NewSkillPackage(r.Name, r.Version, r.Description, r.Body, files)
	if err != nil || pkg.Hash != r.ResourceHash {
		return domain.ErrConflict
	}
	if pkg.ValidatePublication() != nil {
		return domain.ErrInvalid
	}
	return nil
}

// PublishSkill changes only distribution. Visibility cannot silently widen on
// rollback. A withdrawn version cannot be resurrected by an old retry.
func (s *Store) PublishSkill(ctx context.Context, actor identity.Principal, pid, id uuid.UUID, version string, in domain.SkillPublication) (domain.SkillVersion, error) {
	var out domain.SkillVersion
	if in.Audience != "marketplace" && in.Audience != "project" && in.Audience != "withdrawn" || len(in.ResourceHash) != 64 || version == "" {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.request(tx, actor, pid, true); err != nil {
			return err
		}
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?::text,0))`, "skill:"+id.String()).Error; err != nil {
			return err
		}
		owned := func() *gorm.DB {
			return privateSkillVersions(tx, actor.ID, actor.OrgID, actor.ScopeID).Where("skill_id=?", id)
		}
		var row publicationRow
		err := owned().Select(methodProjection+", body, resources, project_id").Where("version=?", version).Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if row.ResourceHash != in.ResourceHash || row.ProjectID != nil && *row.ProjectID != pid {
			return domain.ErrConflict
		}
		out = row.SkillVersion
		out.Owned = true
		target := owned().Where("version=?", version)
		if in.Audience == "withdrawn" {
			if row.Publication == "" {
				return domain.ErrConflict
			}
			if row.Publication == "withdrawn" {
				return nil
			}
			out.Publication = "withdrawn"
			out.Enabled = false
			return target.Updates(map[string]any{"enabled": false, "revoked_at": gorm.Expr("now()"), "metadata": gorm.Expr("metadata - 'current'")}).Error
		}
		if !row.Enabled || row.Publication == "withdrawn" || row.Publication != "" && row.SourceKind != in.Audience {
			return domain.ErrConflict
		}
		if row.Publication == "current" {
			return nil
		}
		if err := row.validate(); err != nil {
			return err
		}
		var current domain.SkillVersion
		result := owned().Select(methodProjection).Where(currentMethod).Where("revoked_at IS NULL").Clauses(clause.Locking{Strength: "UPDATE"}).Limit(1).Find(&current)
		if result.Error != nil {
			return result.Error
		}
		if current.ResourceHash != in.ExpectedCurrentHash {
			return domain.ErrConflict
		}
		if current.ResourceHash != "" {
			if current.SourceKind != in.Audience {
				return domain.ErrConflict
			}
			changed := owned().Where("version=? AND (project_id IS NULL OR project_id=?)", current.Version, pid).
				Update("metadata", gorm.Expr("metadata - 'current'"))
			if changed.Error != nil {
				return changed.Error
			}
			if changed.RowsAffected != 1 {
				return domain.ErrConflict
			}
		}
		changes := map[string]any{
			"published_at": gorm.Expr("now()"),
			"metadata":     gorm.Expr(`metadata || jsonb_build_object('audience',?::text,'current',true)`, in.Audience),
		}
		if in.Audience == "project" {
			changes["project_id"] = pid
		}
		out.SourceKind = in.Audience
		out.Publication = "current"
		return target.Updates(changes).Error
	})
	return out, err
}
