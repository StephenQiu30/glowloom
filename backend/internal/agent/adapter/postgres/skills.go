package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"path"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	skill "github.com/StephenQiu30/glowloom-server/backend/internal/skill/domain"
)

const skillVersionTable = "agent_business.skill_version"
const privateSkillProjection = "skill_id, name, version, description, resource_hash, enabled"

type skillVersionInsertRow struct {
	SkillID      uuid.UUID        `gorm:"column:skill_id"`
	Version      string           `gorm:"column:version"`
	ResourceHash string           `gorm:"column:resource_hash"`
	OwnerActorID uuid.UUID        `gorm:"column:owner_actor_id"`
	OrgID        uuid.UUID        `gorm:"column:org_id"`
	ScopeID      uuid.UUID        `gorm:"column:scope_id"`
	Name         string           `gorm:"column:name"`
	Description  string           `gorm:"column:description"`
	Body         string           `gorm:"column:body"`
	Resources    platformdb.JSONB `gorm:"column:resources"`
	RequestID    uuid.UUID        `gorm:"column:request_id"`
}

func (skillVersionInsertRow) TableName() string {
	return skillVersionTable
}

func privateSkillVersions(db *gorm.DB, actorID, orgID, scopeID uuid.UUID) *gorm.DB {
	return db.Table(skillVersionTable).Where("source_kind = 'private' AND owner_actor_id = ? AND org_id = ? AND scope_id = ?", actorID, orgID, scopeID)
}

func validResource(p string) bool {
	return p != "" && p != "." && !strings.ContainsAny(p, "\\\x00") && !strings.HasPrefix(p, "/") && path.Clean(p) == p && p != ".." && !strings.HasPrefix(p, "../")
}
func skillPackage(in domain.SkillInput) (*skill.SkillPackage, error) {
	if in.RequestID == uuid.Nil || in.SkillID != nil && *in.SkillID == uuid.Nil || len(in.Body) > 262144 || len(in.Resources) > 256 || len(in.Version) > 100 || in.Version == "" || len(in.Description) > 4000 {
		return nil, domain.ErrInvalid
	}
	total := len(in.Body)
	for name, content := range in.Resources {
		if !validResource(name) || len(name) > 1024 || len(content) > 262144 {
			return nil, domain.ErrInvalid
		}
		total += len(content)
	}
	if total > 1<<20 {
		return nil, domain.ErrInvalid
	}
	p, err := skill.NewSkillPackage(in.Name, in.Version, in.Description, in.Body, in.Resources)
	if err != nil {
		return nil, domain.ErrInvalid
	}
	return p, nil
}

// InstallSkill records a private immutable skill version under current project access.
func (s *Store) InstallSkill(ctx context.Context, actor identity.Principal, pid uuid.UUID, in domain.SkillInput) (domain.SkillVersion, error) {
	p, err := skillPackage(in)
	if err != nil {
		return domain.SkillVersion{}, err
	}
	id := uuid.NewSHA1(actor.ScopeID, []byte("skill:"+actor.ID.String()+":"+in.RequestID.String()))
	if in.SkillID != nil {
		id = *in.SkillID
	}
	out := domain.SkillVersion{SourceKind: "private", Owned: true, SkillID: id, Name: p.Name, Version: p.Version, Description: p.Description, ResourceHash: p.Hash, Enabled: true}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.request(tx, actor, pid, true); err != nil {
			return err
		}
		if in.SkillID != nil {
			var count int64
			if err := privateSkillVersions(tx, actor.ID, actor.OrgID, actor.ScopeID).Where("skill_id = ? AND name=?", id, p.Name).Count(&count).Error; err != nil {
				return err
			}
			if count == 0 {
				return domain.ErrNotFound
			}
		}
		resources, err := json.Marshal(p.Resources)
		if err != nil {
			return err
		}
		record := skillVersionInsertRow{
			SkillID:      id,
			Version:      p.Version,
			ResourceHash: p.Hash,
			OwnerActorID: actor.ID,
			OrgID:        actor.OrgID,
			ScopeID:      actor.ScopeID,
			Name:         p.Name,
			Description:  p.Description,
			Body:         p.SkillMD,
			Resources:    platformdb.JSONB(resources),
			RequestID:    in.RequestID,
		}
		if err = tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&record).Error; err != nil {
			return err
		}
		var row struct {
			SkillID               uuid.UUID
			ResourceHash, Version string
			Enabled               bool
		}
		q := privateSkillVersions(tx, actor.ID, actor.OrgID, actor.ScopeID).Select("skill_id, resource_hash, version, enabled").Where("request_id = ?", in.RequestID).Find(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || row.SkillID != id || row.Version != p.Version || row.ResourceHash != p.Hash {
			return domain.ErrConflict
		}
		out.Enabled = row.Enabled
		return nil
	})
	return out, err
}

// ListSkills returns the actor’s imports and explicitly selectable methods.
func (s *Store) ListSkills(ctx context.Context, actor identity.Principal, pid uuid.UUID) ([]domain.SkillVersion, error) {
	out := []domain.SkillVersion{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.request(tx, actor, pid, false); err != nil {
			return err
		}
		return listMethods(tx, actor, pid, false, &out)
	})
	return out, err
}

// DiscoverSkills returns skill versions available to the current execution grant.
func (s *Store) DiscoverSkills(ctx context.Context, g domain.Grant) ([]domain.SkillVersion, error) {
	out := []domain.SkillVersion{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, g.RootRunID)
		if err != nil {
			return err
		}
		trusted, err := s.validate(tx, a, g)
		if err != nil {
			return err
		}
		scope := trusted.Scope
		return listMethods(tx, app.Principal(scope), scope.ProjectID, true, &out)
	})
	return out, err
}

// SetSkillEnabled changes private skill availability under current project access.
func (s *Store) SetSkillEnabled(ctx context.Context, actor identity.Principal, pid, id uuid.UUID, version string, enabled bool) (domain.SkillVersion, error) {
	var out domain.SkillVersion
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.request(tx, actor, pid, true); err != nil {
			return err
		}
		q := tx.Model(&out).Table(skillVersionTable).
			Clauses(clause.Returning{Columns: []clause.Column{
				{Name: "skill_id"},
				{Name: "name"},
				{Name: "version"},
				{Name: "description"},
				{Name: "resource_hash"},
				{Name: "enabled"},
			}}).
			Where("source_kind = 'private' AND revoked_at IS NULL AND skill_id = ? AND version = ? AND owner_actor_id = ? AND org_id = ? AND scope_id = ?",
				id, version, actor.ID, actor.OrgID, actor.ScopeID).
			Update("enabled", enabled)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrNotFound
		}
		return nil
	})
	return out, err
}

// ReadSkill reads one pinned skill resource under the current grant.
func (s *Store) ReadSkill(ctx context.Context, g domain.Grant, id uuid.UUID, version, hash, resource string) (domain.SkillContent, error) {
	if resource != "" && !validResource(resource) {
		return domain.SkillContent{}, domain.ErrInvalid
	}
	var out domain.SkillContent
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, g.RootRunID)
		if err != nil {
			return err
		}
		trusted, err := s.validate(tx, a, g)
		if err != nil {
			return err
		}
		scope := trusted.Scope
		pinned := false
		for _, pin := range a.SkillPins {
			if pin.SkillID == id && pin.Version == version && pin.ResourceHash == hash {
				pinned = true
				break
			}
		}
		if !pinned {
			return domain.ErrConflict
		}
		var row struct {
			SkillID                                        uuid.UUID
			Name, Version, Description, ResourceHash, Body string
			Resources                                      []byte
			Enabled                                        bool
		}
		err = availableMethods(tx, app.Principal(scope), scope.ProjectID, false).
			Select(privateSkillProjection+", body, resources").
			Where("skill_id = ? AND version = ? AND enabled", id, version).
			Clauses(clause.Locking{Strength: "SHARE"}).Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.ErrNotFound
		}
		if err != nil {
			return err
		}
		if row.ResourceHash != hash {
			return domain.ErrConflict
		}
		var bundleResources map[string][]byte
		if json.Unmarshal(row.Resources, &bundleResources) != nil {
			return domain.ErrInvalid
		}
		bundle, err := skill.NewSkillPackage(row.Name, row.Version, row.Description, row.Body, bundleResources)
		if err != nil || bundle.Hash != row.ResourceHash {
			return domain.ErrConflict
		}
		out = domain.SkillContent{SkillVersion: domain.SkillVersion{SkillID: row.SkillID, Name: row.Name, Version: row.Version, Description: row.Description, ResourceHash: row.ResourceHash, Enabled: true}, ResourcePath: resource, Content: []byte(row.Body)}
		if resource != "" {
			contents, ok := bundleResources[resource]
			if !ok {
				return domain.ErrNotFound
			}
			out.Content = contents
		} else {
			out.Resources = bundleResources
		}
		return nil
	})
	return out, err
}

func validatePins(tx *gorm.DB, scope domain.Scope, pins []domain.SkillPin, admission bool) error {
	for _, pin := range pins {
		var row struct{ SkillID uuid.UUID }
		methods := availableMethods(tx, app.Principal(scope), scope.ProjectID, admission).Where("revoked_at IS NULL")
		if admission {
			methods = methods.Where("published_at IS NULL OR " + currentMethod)
		}
		err := methods.Select("skill_id").
			Where("skill_id = ? AND version = ? AND resource_hash = ? AND enabled", pin.SkillID, pin.Version, pin.ResourceHash).
			Clauses(clause.Locking{Strength: "SHARE"}).Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.ErrBlocked
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// ListPublishedCatalogSkills resolves one version per visible name. Published
// names without an active version suppress lower-priority local copies.
func (s *Store) ListPublishedCatalogSkills(ctx context.Context, projectID uuid.UUID, entry string) ([]domain.PublishedSkillRecord, error) {
	type rawRow struct {
		SkillID      uuid.UUID
		Name         string
		Version      string
		Description  string
		ResourceHash string
		SourceKind   string
		Enabled      bool
		Body         string
		Resources    []byte
		Metadata     []byte
	}
	db := s.db.WithContext(ctx)
	public := db.Session(&gorm.Session{NewDB: true}).
		Where("source_kind IN ? AND project_id IS NULL", []string{"builtin", "marketplace"})
	if projectID != uuid.Nil {
		public = public.Or("source_kind = ? AND project_id = ?", "project", projectID)
	}
	query := db.Table(skillVersionTable).
		Select("DISTINCT ON (name) skill_id, name, version, description, resource_hash, source_kind, (enabled AND revoked_at IS NULL) AS enabled, body, resources, metadata").
		Where("published_at IS NOT NULL").
		Where(public)
	if entry != "" {
		entries, err := json.Marshal([]string{entry})
		if err != nil {
			return nil, err
		}
		query = query.Where("(metadata->'entries' IS NULL OR metadata->'entries' = '[]'::jsonb OR metadata->'entries' @> ?::jsonb)", string(entries))
	}
	var rows []rawRow
	if err := query.Order("name, (source_kind = 'project') DESC, (enabled AND revoked_at IS NULL) DESC, published_at DESC, version DESC, skill_id").
		Limit(201).Find(&rows).Error; err != nil {
		return nil, err
	}
	// Never present a truncated catalog as permission to fall back to disk.
	if len(rows) > 200 {
		return nil, domain.ErrUnavailable
	}
	out := make([]domain.PublishedSkillRecord, 0, len(rows))
	for _, row := range rows {
		if !row.Enabled {
			out = append(out, domain.PublishedSkillRecord{Name: row.Name})
			continue
		}
		var resources map[string][]byte
		if len(row.Resources) > 0 {
			if err := json.Unmarshal(row.Resources, &resources); err != nil {
				out = append(out, domain.PublishedSkillRecord{Name: row.Name})
				continue
			}
		}
		out = append(out, domain.PublishedSkillRecord{
			SkillID:      row.SkillID,
			Name:         row.Name,
			Version:      row.Version,
			Description:  row.Description,
			ResourceHash: row.ResourceHash,
			SourceKind:   row.SourceKind,
			Enabled:      row.Enabled,
			Body:         row.Body,
			Resources:    resources,
			MetadataJSON: row.Metadata,
		})
	}
	return out, nil
}

// ValidatePinnedSkills retains active version locks through model dispatch
// admission, so disabling a previously loaded Skill cannot open another action.
func ValidatePinnedSkills(tx *gorm.DB, run uuid.UUID, scope domain.Scope) error {
	raw, err := json.Marshal(scope)
	if err != nil {
		return err
	}
	var row struct{ SkillPins []byte }
	q := tx.Table("agent_business.run_authorization").Select("skill_pins").Where("root_run_id = ? AND scope = ?::jsonb", run, string(raw)).Find(&row)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ErrNotFound
	}
	var pins []domain.SkillPin
	if json.Unmarshal(row.SkillPins, &pins) != nil {
		return domain.ErrInvalid
	}
	return validatePins(tx, scope, pins, false)
}
