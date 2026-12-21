package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// SubjectSourceActorFactory resolves target and personal authority in this snapshot.
type SubjectSourceActorFactory func(*gorm.DB) application.SubjectSourceActor

// SubjectProjectScope projects candidate project identities in the catalogue snapshot.
type SubjectProjectScope func(tx *gorm.DB, orgID, scopeID uuid.UUID) *gorm.DB

// SubjectOperationOutputs projects legacy generation provenance in the catalogue snapshot.
type SubjectOperationOutputs func(tx *gorm.DB, actorID, orgID, scopeID uuid.UUID, projects *gorm.DB) *gorm.DB

// SubjectCatalogueStore selects personal originals and proven initiating outputs.
// It never broadens the ordinary project media or personal history routes.
type SubjectCatalogueStore struct {
	db               *gorm.DB
	library          *LibraryStore
	actors           SubjectSourceActorFactory
	projectScope     SubjectProjectScope
	operationOutputs SubjectOperationOutputs
}

// NewSubjectCatalogueStore composes current authority with the owning media loader.
func NewSubjectCatalogueStore(db *gorm.DB, library *LibraryStore, actors SubjectSourceActorFactory, projectScope SubjectProjectScope, operationOutputs SubjectOperationOutputs) *SubjectCatalogueStore {
	return &SubjectCatalogueStore{db: db, library: library, actors: actors, projectScope: projectScope, operationOutputs: operationOutputs}
}

type subjectCatalogueRow struct {
	ID         uuid.UUID
	Source     application.SubjectSourceKind
	ProjectID  *uuid.UUID
	Revision   int64
	Favorite   bool
	Upscaled   bool
	Title      string
	Kind       string
	CreateTime time.Time
	UpdateTime time.Time
	AssetFacts []byte
}

func (r subjectCatalogueRow) item() (application.SubjectSourceItem, error) {
	a, err := decodeLibraryAsset(r.AssetFacts)
	if err != nil || a.ContainsRealPerson || a.ConsentRecordID != nil {
		return application.SubjectSourceItem{}, application.ErrUnavailable
	}
	if r.Source == application.SubjectSourcePersonalAsset && (a.Personal == nil || a.ProjectID != uuid.Nil || r.ID != a.ID) || (r.Source == application.SubjectSourceGeneratedOutput || r.Source == application.SubjectSourceProjectAsset) && (a.Personal != nil || r.ProjectID == nil || a.ProjectID != *r.ProjectID) {
		return application.SubjectSourceItem{}, application.ErrUnavailable
	}
	item := application.SubjectSourceItem{ID: r.ID, Source: r.Source, ProjectID: r.ProjectID, Revision: r.Revision, Favorite: r.Favorite, Upscaled: r.Upscaled, Title: r.Title, Kind: r.Kind, CreatedAt: r.CreateTime, UpdatedAt: r.UpdateTime, Media: application.SubjectSourceMedia{LibraryAssetSummary: application.PersonalUploadSummary(a), Origin: string(a.Origin)}}
	if err := item.Validate(); err != nil {
		return application.SubjectSourceItem{}, err
	}
	return item, nil
}

func subjectCatalogue(tx *gorm.DB, actor, personal application.Actor, library uuid.UUID, projects, operationOutputs *gorm.DB) *gorm.DB {
	personalEntries := tx.Table("(?) AS entries", libraryEntries(tx, personal, domain.LibraryScope{Kind: domain.LibraryPersonal}, library)).
		Select("entries.asset_id AS id, ? AS source, NULL::uuid AS project_id, entries.revision, entries.favorite, false AS upscaled, entries.title, entries.kind, entries.create_time, entries.update_time, entries.asset_facts, concat_ws(' ', entries.title, entries.note, entries.source_label, entries.tags::text) AS search_text", application.SubjectSourcePersonalAsset).
		Where("entries.asset_id IS NOT NULL AND entries.catalog_state = ?", domain.LibraryItemStateActive).
		Where("entries.kind IN ?", []domain.Kind{domain.KindImage, domain.KindVideo, domain.KindAudio}).
		Where("entries.asset_facts ->> 'contains_real_person' = ? AND entries.asset_facts ->> 'consent_record_id' IS NULL", "false").
		Where("entries.asset_facts ->> 'sha256' ~ ?", "^[a-f0-9]{64}$").
		Where("(entries.asset_facts ->> 'byte_size')::bigint BETWEEN ? AND CASE entries.kind WHEN ? THEN ?::bigint WHEN ? THEN ?::bigint ELSE ?::bigint END", 1, domain.KindImage, application.MaxUploadImageBytes, domain.KindVideo, application.MaxUploadVideoBytes, application.MaxUploadAudioBytes)

	generatedOutputs := tx.Table("(?) AS output", operationOutputs).
		Select(`output.id, ? AS source, output.project_id, COALESCE(output.revision, ?) AS revision,
			COALESCE(output.favorite, false) AS favorite, output.upscaled,
			LEFT(COALESCE(NULLIF(asset.file_name, ''), asset.kind), 240) AS title, asset.kind, output.create_time,
			GREATEST(output.update_time, asset.update_time) AS update_time, to_jsonb(asset) AS asset_facts,
			concat_ws(' ', asset.file_name, output.input_text) AS search_text`,
			application.SubjectSourceGeneratedOutput, application.SubjectSourceRevisionInitial).
		Joins("JOIN media.media_asset AS asset ON asset.id = output.media_asset_id AND asset.project_id = output.project_id").
		Joins("LEFT JOIN media.library AS project_library ON project_library.kind = ? AND project_library.project_id = output.project_id AND project_library.org_id = output.org_id", domain.LibraryProject).
		Joins("LEFT JOIN media.library_item AS catalog_item ON catalog_item.library_id = project_library.id AND catalog_item.asset_id = asset.id").
		Where("output.moderation_status = ?", domain.ModerationPassed).
		Where("asset.kind IN ? AND asset.personal_org_id IS NULL AND asset.personal_actor_id IS NULL", []domain.Kind{domain.KindImage, domain.KindVideo, domain.KindAudio}).
		Where("asset.is_delete = ? AND asset.status = ? AND asset.moderation_status = ? AND asset.contains_real_person = ? AND asset.consent_record_id IS NULL", false, domain.StatusReady, domain.ModerationPassed, false).
		Where("asset.sha256 ~ ?", "^[a-f0-9]{64}$").
		Where("(asset.kind = ? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind = ? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind = ? AND asset.byte_size BETWEEN ? AND ?)", domain.KindImage, 1, application.MaxUploadImageBytes, domain.KindVideo, 1, application.MaxUploadVideoBytes, domain.KindAudio, 1, application.MaxUploadAudioBytes).
		Where("COALESCE(catalog_item.catalog_state, ?) = ? AND catalog_item.purged_at IS NULL", domain.LibraryItemStateActive, domain.LibraryItemStateActive)
	activePurgeStatuses := []domain.PurgeItemStatus{domain.PurgeItemStatusQueued, domain.PurgeItemStatusRunning, domain.PurgeItemStatusNeedsReconciliation, domain.PurgeItemStatusSucceeded}
	purges := tx.Model(&purgeItemRow{}).Select("item_id").Where("item_id = asset.id AND status IN ?", activePurgeStatuses)
	generatedOutputs = generatedOutputs.Where("NOT EXISTS (?)", purges)
	gatewayOutputs := tx.Table("ai.output AS output").
		Select("output.asset_id AS id, ? AS source,p.id AS project_id,? AS revision,COALESCE(meta.favorite,false) AS favorite,false AS upscaled,LEFT(COALESCE(NULLIF(asset.file_name,''),asset.kind),240) AS title,asset.kind,output.created_at AS create_time,GREATEST(output.updated_at,asset.update_time) AS update_time,to_jsonb(asset) AS asset_facts,concat_ws(' ',asset.file_name,CASE WHEN request.actor_id=? THEN creation.presentation->>'final_prompt' END) AS search_text", application.SubjectSourceGeneratedOutput, application.SubjectSourceRevisionInitial, actor.ID).
		Joins("JOIN ai.request request ON request.id=output.request_id AND request.state='settled'").
		Joins("LEFT JOIN ai.creation creation ON creation.id=request.id AND creation.actor_id=request.actor_id AND creation.scope_id=request.scope_id AND creation.project_id=request.project_id").
		Joins("LEFT JOIN ai.history meta ON meta.request_id=request.id AND meta.actor_id=?", actor.ID).
		Joins("JOIN (?) AS p ON p.id=request.project_id", projects).
		Joins("JOIN media.media_asset asset ON asset.id=output.asset_id AND asset.source_ai_request_id=request.id AND asset.project_id=p.id").
		Joins("LEFT JOIN media.library project_library ON project_library.kind=? AND project_library.project_id=p.id AND project_library.org_id=p.org_id", domain.LibraryProject).
		Joins("LEFT JOIN media.library_item catalog_item ON catalog_item.library_id=project_library.id AND catalog_item.asset_id=asset.id").
		Where("request.scope_id=? AND (creation.id IS NOT NULL OR request.origin=?)", actor.ScopeID, "subject.voice").
		Where("meta.deleted_at IS NULL").
		Where("output.state='ready' AND NOT asset.is_delete AND asset.status='ready' AND asset.moderation_status='passed' AND NOT asset.contains_real_person AND asset.consent_record_id IS NULL AND asset.personal_org_id IS NULL AND asset.personal_actor_id IS NULL").
		Where("asset.sha256 ~ ? AND asset.kind IN ?", "^[a-f0-9]{64}$", []domain.Kind{domain.KindImage, domain.KindVideo, domain.KindAudio}).
		Where("(asset.kind=? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind=? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind=? AND asset.byte_size BETWEEN ? AND ?)", domain.KindImage, 1, application.MaxUploadImageBytes, domain.KindVideo, 1, application.MaxUploadVideoBytes, domain.KindAudio, 1, application.MaxUploadAudioBytes).
		Where("COALESCE(catalog_item.catalog_state,?)=? AND catalog_item.purged_at IS NULL", domain.LibraryItemStateActive, domain.LibraryItemStateActive).
		Where("NOT EXISTS (?)", purges)

	// Project visibility is restricted by the supplied scope projection and
	// rechecked before signing. A peer's prompts and history metadata stay private.
	if actor.ScopeID == personal.ScopeID {
		gatewayOutputs = gatewayOutputs.Where("request.actor_id=?", actor.ID)
		return tx.Table("(?) AS catalogue", gorm.Expr("(?) UNION ALL (?) UNION ALL (?)", personalEntries, generatedOutputs, gatewayOutputs))
	}
	projectEntries := tx.Table("media.media_asset asset").
		Select(`asset.id,? AS source,p.id AS project_id,asset.revision,false AS favorite,false AS upscaled,
			LEFT(COALESCE(NULLIF(catalog_item.title,''),NULLIF(asset.file_name,''),asset.kind),240) AS title,
			asset.kind,asset.create_time,asset.update_time,to_jsonb(asset) AS asset_facts,
			concat_ws(' ',asset.file_name,catalog_item.title) AS search_text`, application.SubjectSourceProjectAsset).
		Joins("JOIN (?) AS p ON p.id=asset.project_id", projects).
		Joins("LEFT JOIN media.library project_library ON project_library.kind=? AND project_library.project_id=p.id AND project_library.org_id=p.org_id", domain.LibraryProject).
		Joins("LEFT JOIN media.library_item catalog_item ON catalog_item.library_id=project_library.id AND catalog_item.asset_id=asset.id").
		Where("asset.source_operation_id IS NULL AND asset.source_ai_request_id IS NULL AND asset.personal_actor_id IS NULL AND asset.personal_org_id IS NULL").
		Where("NOT asset.is_delete AND asset.status='ready' AND asset.moderation_status='passed' AND NOT asset.contains_real_person AND asset.consent_record_id IS NULL").
		Where("asset.sha256 ~ ?", "^[a-f0-9]{64}$").
		Where("(asset.kind=? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind=? AND asset.byte_size BETWEEN ? AND ?) OR (asset.kind=? AND asset.byte_size BETWEEN ? AND ?)", domain.KindImage, 1, application.MaxUploadImageBytes, domain.KindVideo, 1, application.MaxUploadVideoBytes, domain.KindAudio, 1, application.MaxUploadAudioBytes).
		Where("COALESCE(catalog_item.catalog_state,?)=? AND catalog_item.purged_at IS NULL", domain.LibraryItemStateActive, domain.LibraryItemStateActive).
		Where("NOT EXISTS (?)", purges)
	return tx.Table("(?) AS catalogue", gorm.Expr("(?) UNION ALL (?) UNION ALL (?) UNION ALL (?)", personalEntries, generatedOutputs, gatewayOutputs, projectEntries))
}

func filterSubjectCatalogue(query *gorm.DB, input application.SubjectCatalogueQuery) *gorm.DB {
	query = query.Where("kind = ?", input.Kind)
	if input.FavoriteOnly {
		query = query.Where("favorite = ?", true)
	}
	if input.Quality == application.SubjectSourceQualityUpscaled {
		query = query.Where("upscaled = ?", true)
	}
	if input.Search != "" {
		query = query.Where("strpos(lower(search_text), lower(?)) > ?", input.Search, 0)
	}
	return query
}

func (s *SubjectCatalogueStore) read(ctx context.Context, actor application.Actor, consume func(tx *gorm.DB, personal application.Actor, library uuid.UUID, projects, operationOutputs *gorm.DB) error) error {
	if s == nil || s.db == nil || s.library == nil || s.actors == nil || s.projectScope == nil || s.operationOutputs == nil {
		return application.ErrUnavailable
	}
	return platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		access := s.actors(tx)
		if access == nil {
			return application.ErrUnavailable
		}
		personal, err := access.PersonalSourceActor(ctx, actor, false)
		if err != nil {
			return err
		}
		if personal.ID != actor.ID || personal.SessionID != actor.SessionID || personal.ID == uuid.Nil || personal.ScopeID == uuid.Nil || personal.OrgID == uuid.Nil {
			return application.ErrNotFound
		}
		if err := s.library.requireCurrentActor(tx, personal); err != nil {
			return err
		}
		if _, err := s.library.authorize(ctx, tx, personal, domain.LibraryScope{Kind: domain.LibraryPersonal}, false); err != nil {
			return err
		}
		library, err := readLibrary(tx, personal, domain.LibraryScope{Kind: domain.LibraryPersonal}, false)
		if err != nil {
			return err
		}
		projects := s.projectScope(tx, actor.OrgID, actor.ScopeID)
		if projects == nil {
			return application.ErrUnavailable
		}
		operationOutputs := s.operationOutputs(tx, actor.ID, actor.OrgID, actor.ScopeID, projects)
		if operationOutputs == nil {
			return application.ErrUnavailable
		}
		return consume(tx, personal, library.ID, projects, operationOutputs)
	})
}

func (s *SubjectCatalogueStore) projects(ctx context.Context, tx, query *gorm.DB, actor application.Actor) error {
	var projects []uuid.UUID
	if err := query.Where("project_id IS NOT NULL").Distinct("project_id").Order("project_id").Pluck("project_id", &projects).Error; err != nil {
		return fmt.Errorf("read subject source projects: %w", err)
	}
	for _, project := range projects {
		if _, err := s.library.authorize(ctx, tx, actor, domain.LibraryScope{Kind: domain.LibraryProject, ProjectID: &project}, false); err != nil {
			return err
		}
	}
	return nil
}

// List authorizes and filters both owning sources before count and stable paging.
func (s *SubjectCatalogueStore) List(ctx context.Context, actor application.Actor, input application.SubjectCatalogueQuery) (application.SubjectSourcePage, error) {
	if err := input.Validate(); err != nil {
		return application.SubjectSourcePage{}, err
	}
	var page application.SubjectSourcePage
	err := s.read(ctx, actor, func(tx *gorm.DB, personal application.Actor, library uuid.UUID, projects, operationOutputs *gorm.DB) error {
		page = application.SubjectSourcePage{CurrentActorID: actor.ID, CurrentScopeID: actor.ScopeID, Items: []application.SubjectSourceItem{}, Page: input.Page, PageSize: input.PageSize, Capabilities: application.SubjectSourceCapabilities{UpscaledFilter: true}}
		if err := s.projects(ctx, tx, filterSubjectCatalogue(subjectCatalogue(tx, actor, personal, library, projects, operationOutputs), input), actor); err != nil {
			return err
		}
		var collisions []struct{ ID uuid.UUID }
		if err := subjectCatalogue(tx, actor, personal, library, projects, operationOutputs).Select("id").Group("id").Having("COUNT(*) > ?", 1).Limit(1).Find(&collisions).Error; err != nil {
			return fmt.Errorf("check subject source identities: %w", err)
		}
		if len(collisions) != 0 {
			return application.ErrUnavailable
		}
		if err := filterSubjectCatalogue(subjectCatalogue(tx, actor, personal, library, projects, operationOutputs), input).Count(&page.Total).Error; err != nil {
			return fmt.Errorf("count subject source catalogue: %w", err)
		}
		var rows []subjectCatalogueRow
		if err := filterSubjectCatalogue(subjectCatalogue(tx, actor, personal, library, projects, operationOutputs), input).
			Order("update_time DESC").Order("id ASC").Limit(input.PageSize).
			Offset((input.Page - 1) * input.PageSize).Find(&rows).Error; err != nil {
			return fmt.Errorf("read subject source catalogue: %w", err)
		}
		for _, row := range rows {
			item, err := row.item()
			if err != nil {
				return err
			}
			page.Items = append(page.Items, item)
		}
		return nil
	})
	return page, err
}

// Detail resolves only one source ID under fresh initiator and owner authority.
func (s *SubjectCatalogueStore) Detail(ctx context.Context, actor application.Actor, id uuid.UUID) (application.SubjectSourceItem, error) {
	if id == uuid.Nil {
		return application.SubjectSourceItem{}, application.ErrNotFound
	}
	var item application.SubjectSourceItem
	err := s.read(ctx, actor, func(tx *gorm.DB, personal application.Actor, library uuid.UUID, projects, operationOutputs *gorm.DB) error {
		var rows []subjectCatalogueRow
		if err := subjectCatalogue(tx, actor, personal, library, projects, operationOutputs).Where("id = ?", id).Limit(2).Find(&rows).Error; err != nil {
			return fmt.Errorf("read subject source: %w", err)
		}
		if len(rows) == 0 {
			return application.ErrNotFound
		}
		if len(rows) != 1 {
			return application.ErrUnavailable
		}
		if rows[0].ProjectID != nil {
			if _, err := s.library.authorize(ctx, tx, actor, domain.LibraryScope{Kind: domain.LibraryProject, ProjectID: rows[0].ProjectID}, false); err != nil {
				return err
			}
		}
		var err error
		item, err = rows[0].item()
		return err
	})
	return item, err
}

var _ application.SubjectCatalogue = (*SubjectCatalogueStore)(nil)

// FindLibraryMedia uses the closed server-resolved owner and an asset identity.
// Catalogue metadata IDs are not media identities. This reader is composed
// only behind SubjectLibrary's source proof and does not
// alter ordinary media routes or infer generation ownership from project access.
func (s *SubjectCatalogueStore) FindLibraryMedia(ctx context.Context, actor application.Actor, scope domain.LibraryScope, id uuid.UUID) (application.LibraryMediaFile, error) {
	if s == nil {
		return application.LibraryMediaFile{}, application.ErrNotFound
	}
	return s.library.findSubjectLibraryMedia(ctx, actor, scope, id)
}

func (s *LibraryStore) findSubjectLibraryMedia(ctx context.Context, actor application.Actor, scope domain.LibraryScope, id uuid.UUID) (application.LibraryMediaFile, error) {
	if s == nil || id == uuid.Nil {
		return application.LibraryMediaFile{}, application.ErrNotFound
	}
	var file application.LibraryMediaFile
	err := s.read(ctx, actor, scope, func(tx *gorm.DB, library libraryRow) error {
		var rows []libraryEntryRow
		if err := libraryEntries(tx, actor, scope, library.ID).
			Where("asset_id = ? AND catalog_state = ?", id, domain.LibraryItemStateActive).
			Limit(2).Find(&rows).Error; err != nil {
			return fmt.Errorf("read subject source original: %w", err)
		}
		if len(rows) != 1 {
			return application.ErrNotFound
		}
		expected, err := decodeLibraryAsset(rows[0].AssetFacts)
		if err != nil || expected.ID != id {
			return application.ErrUnavailable
		}
		file, err = NewSubjectSourceStore(tx, nil).ReadBoundSubjectSource(ctx, id)
		if err != nil {
			return err
		}
		actual := file.Asset
		samePersonal := expected.Personal == nil && actual.Personal == nil || expected.Personal != nil && actual.Personal != nil && *expected.Personal == *actual.Personal
		if expected.ProjectID != actual.ProjectID || !samePersonal || expected.Revision != actual.Revision || expected.Kind != actual.Kind {
			return application.ErrNotFound
		}
		return nil
	})
	return file, err
}

var _ application.LibraryMediaReader = (*SubjectCatalogueStore)(nil)
