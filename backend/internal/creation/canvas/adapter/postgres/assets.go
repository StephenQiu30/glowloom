package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// AssetAccessFactory binds the inventory authority to the read transaction.
type AssetAccessFactory func(*gorm.DB) application.AssetAccess

// AssetStore owns the actual-document asset inventory.
type AssetStore struct {
	inventory application.AssetInventory
	db        *gorm.DB
	access    AssetAccessFactory
}

// NewAssetStore injects the existing database and current request authority.
func NewAssetStore(database *gorm.DB, access AssetAccessFactory) *AssetStore {
	return &AssetStore{db: database, access: access}
}

// ListAssets authorizes the selected scope even when the result is empty.
func (s *AssetStore) ListAssets(ctx context.Context, actor identity.Principal, input application.AssetListInput) (application.AssetPage, error) {
	page := application.AssetPage{Items: []application.AssetCanvas{}}
	input, err := application.NormalizeAssetListInput(input)
	if err != nil {
		return page, err
	}
	if s == nil || s.db == nil || s.access == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || actor.ScopeID == uuid.Nil {
		return page, application.ErrNotFound
	}
	err = db.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		page = application.AssetPage{Items: []application.AssetCanvas{}}
		access := s.access(tx)
		if access == nil {
			return application.ErrNotFound
		}
		if err := access.AuthorizeScope(ctx, actor); err != nil {
			return err
		}
		items, err := s.inventoryRows(ctx, tx, actor, input)
		if err != nil {
			return err
		}
		checked := make(map[uuid.UUID]bool)
		for _, item := range items {
			if !checked[item.ProjectID] {
				if err := access.AuthorizeProject(ctx, actor, item.ProjectID); err != nil {
					return err
				}
				checked[item.ProjectID] = true
			}
		}
		for index := range items {
			if items[index].CoverAssetID != nil {
				available, err := access.AssetCoverAvailable(ctx, actor, items[index].ProjectID, *items[index].CoverAssetID)
				if err != nil {
					return err
				}
				if !available {
					items[index].CoverAssetID = nil
					items[index].CoverUnavailable = true
				}
			}
		}
		if len(items) > input.Limit {
			items = items[:input.Limit]
			last := items[len(items)-1]
			position := last.UpdatedAt
			if input.Sort == "created" {
				position = last.CreatedAt
			}
			page.Next = &application.AssetCursor{ID: last.ID, Time: position}
		}
		page.Items = append(page.Items, items...)
		return nil
	})
	return page, err
}

// WithInventory selects the independent owner. A failed request never retries against local documents.
func (s *AssetStore) WithInventory(reader application.AssetInventory) *AssetStore {
	s.inventory = reader
	return s
}

func (s *AssetStore) inventoryRows(ctx context.Context, tx *gorm.DB, actor identity.Principal, input application.AssetListInput) ([]application.AssetCanvas, error) {
	visible := func(db *gorm.DB) *gorm.DB {
		return db.Table("workspace.project").
			Select("id, initial_canvas_id, independent_media, name, revision, cover_asset_id").
			Where("org_id = ? AND owner_scope_id = ? AND NOT is_delete AND status IN ?", actor.OrgID, actor.ScopeID, []string{"active", "archived"})
	}
	if s.inventory == nil {
		return readAssetRows(tx, actor, input, visible(tx.Session(&gorm.Session{NewDB: true})))
	}
	// Merge the first Limit+1 rows from disjoint project batches under the same keyset cursor.
	var after uuid.UUID
	var items []application.AssetCanvas
	for {
		var projects []application.AssetProjectView
		if err := visible(tx).Where("id > ?", after).Order("id").Limit(256).Scan(&projects).Error; err != nil {
			return nil, err
		}
		if len(projects) == 0 {
			break
		}
		rows, err := s.inventory.ReadAssetBatch(ctx, actor, input, projects)
		if err != nil {
			return nil, err
		}
		items = append(items, rows...)
		slices.SortFunc(items, func(a, b application.AssetCanvas) int {
			cmp := a.UpdatedAt.Compare(b.UpdatedAt)
			if input.Sort == "created" {
				cmp = a.CreatedAt.Compare(b.CreatedAt)
			}
			if cmp == 0 {
				cmp = bytes.Compare(a.ID[:], b.ID[:])
			}
			if input.Order == "asc" {
				return cmp
			}
			return -cmp
		})
		items = items[:min(len(items), input.Limit+1)]
		if len(projects) < 256 {
			break
		}
		after = projects[len(projects)-1].ID
	}
	return items, nil
}

// ReadAssetBatch joins current project presentation with registered Canvas documents only.
func (s *ServiceLifecycle) ReadAssetBatch(ctx context.Context, actor identity.Principal, input application.AssetListInput, batch []application.AssetProjectView) ([]application.AssetCanvas, error) {
	input, err := application.NormalizeAssetListInput(input)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(batch)
	if err != nil {
		return nil, err
	}
	tx := s.db.WithContext(ctx)
	registered := tx.Session(&gorm.Session{NewDB: true}).
		Table("jsonb_to_recordset(?::jsonb) AS v(id uuid, initial_canvas_id uuid, independent_media boolean, name text, revision bigint, cover_asset_id uuid)", db.JSONB(body)).
		Select("v.*").
		Joins("JOIN canvas.project_registration AS r ON r.project_id = v.id AND r.canvas_id = v.initial_canvas_id").
		Where("r.org_id = ? AND r.scope_id = ? AND r.state = ?", actor.OrgID, actor.ScopeID, "created")
	return readAssetRows(tx, actor, input, registered)
}

func readAssetRows(tx *gorm.DB, actor identity.Principal, input application.AssetListInput, projects *gorm.DB) ([]application.AssetCanvas, error) {
	column := "d.update_time"
	if input.Sort == "created" {
		column = "d.create_time"
	}
	query := tx.Table("canvas.document AS d").
		Select(`d.id, d.project_id,
 CASE WHEN p.initial_canvas_id = d.id THEN p.name ELSE d.name END AS name,
 d.kind, d.revision, d.create_time AS created_at, d.update_time AS updated_at,
 d.asset_collection AS collection, COALESCE(pref.favorite, false) AS favorite,
 COALESCE(pref.revision, 0) AS favorite_revision, p.revision AS project_revision,
 (d.asset_collection = 'current') AS can_copy_project,
 CASE WHEN p.initial_canvas_id = d.id AND p.cover_asset_id IS NOT NULL THEN p.cover_asset_id
 ELSE (SELECT n.ref_id FROM canvas.node n WHERE n.document_id = d.id AND n.node_type = 'image'
 AND n.ref_type = 'media_asset' AND n.ref_id IS NOT NULL AND NOT n.is_delete ORDER BY n.z_index, n.id LIMIT 1) END AS cover_asset_id,
 COALESCE(p.initial_canvas_id = d.id, false) AS is_main`).
		Joins("JOIN (?) AS p ON p.id = d.project_id", projects).
		Joins("LEFT JOIN canvas.asset_preference AS pref ON pref.document_id = d.id AND pref.actor_id = ?::uuid AND pref.scope_id = ?::uuid", actor.ID, actor.ScopeID).
		Where("NOT d.is_delete AND d.kind = ? AND d.asset_collection = ?", input.Kind, input.Collection).
		Where("p.independent_media IS NOT TRUE OR d.id IS DISTINCT FROM p.initial_canvas_id OR " + hasCanvasContent)
	if input.FavoriteOnly {
		query = query.Where("COALESCE(pref.favorite, false)")
	}
	if input.Search != "" {
		query = query.Where("strpos(lower(CASE WHEN p.initial_canvas_id = d.id THEN p.name ELSE d.name END), lower(?)) > 0", input.Search)
	}
	if input.CreatedFrom != nil {
		query = query.Where("d.create_time >= ?", *input.CreatedFrom)
	}
	if input.CreatedBefore != nil {
		query = query.Where("d.create_time < ?", *input.CreatedBefore)
	}
	direction, comparison := "DESC", "<"
	if input.Order == "asc" {
		direction, comparison = "ASC", ">"
	}
	if input.After != nil {
		query = query.Where("("+column+", d.id) "+comparison+" (?, ?::uuid)", input.After.Time, input.After.ID)
	}
	var items []application.AssetCanvas
	if err := query.Order(column + " " + direction + ", d.id " + direction).Limit(input.Limit + 1).Scan(&items).Error; err != nil {
		return nil, fmt.Errorf("read canvas assets: %w", err)
	}
	return items, nil
}
