package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// AssetMutationFactory binds lifecycle owners to the enclosing command transaction.
type AssetMutationFactory func(*gorm.DB) application.AssetMutationAccess

// AssetCommandStore keeps personal preferences and existing lifecycle receipts atomic.
type AssetCommandStore struct {
	remote AssetOwner
	db     *gorm.DB
	access AssetMutationFactory
}

// NewAssetCommandStore injects the database and transaction-bound owning-module ports.
func NewAssetCommandStore(database *gorm.DB, access AssetMutationFactory) *AssetCommandStore {
	return &AssetCommandStore{db: database, access: access}
}

type assetPreferenceRow struct {
	ActorID    uuid.UUID `gorm:"column:actor_id"`
	ScopeID    uuid.UUID `gorm:"column:scope_id"`
	DocumentID uuid.UUID `gorm:"column:document_id"`
	Favorite   bool      `gorm:"column:favorite"`
	Revision   int64     `gorm:"column:revision"`
}

func (assetPreferenceRow) TableName() string { return "canvas.asset_preference" }

// lockFavoriteAsset uses PostgreSQL-only pg_advisory_xact_lock that cannot be expressed with GORM query builders.
func lockFavoriteAsset(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(69361, hashtext(?))`, key).Error
}

func assetCommandFacts(tx *gorm.DB, actor identity.Principal, id uuid.UUID, write bool) (application.AssetMutationFacts, error) {
	var facts application.AssetMutationFacts
	strength := "SHARE"
	if write {
		strength = "UPDATE"
	}
	read := tx.Table("canvas.document AS d").
		Select("d.id, d.project_id, d.revision, p.revision AS project_revision, COALESCE(p.initial_canvas_id = d.id, false) AS is_main, d.asset_collection AS collection").
		Joins("JOIN workspace.project AS p ON p.id = d.project_id").
		Where("d.id = ? AND p.org_id = ? AND p.owner_scope_id = ? AND NOT d.is_delete AND NOT p.is_delete AND p.status IN ?",
			id, actor.OrgID, actor.ScopeID, []string{"active", "archived"}).
		Clauses(clause.Locking{Strength: strength, Table: clause.Table{Name: "p, d", Raw: true}}).
		Scan(&facts)
	if read.Error != nil {
		return facts, read.Error
	}
	if read.RowsAffected != 1 {
		return facts, application.ErrNotFound
	}
	return facts, nil
}

func favoriteAsset(tx *gorm.DB, actor identity.Principal, facts application.AssetMutationFacts, item application.AssetCommandItem, favorite bool) (application.AssetCommandResult, error) {
	result := application.AssetCommandResult{ID: item.ID, Revision: application.Revision(facts.Revision), ProjectRevision: facts.ProjectRevision}
	if err := lockFavoriteAsset(tx, actor.ID.String()+":"+actor.ScopeID.String()+":"+item.ID.String()); err != nil {
		return result, err
	}
	var current struct {
		Favorite bool
		Revision int64
	}
	read := tx.Table("canvas.asset_preference").
		Select("favorite, revision").
		Where("actor_id = ? AND scope_id = ? AND document_id = ?", actor.ID, actor.ScopeID, item.ID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&current)
	if read.Error != nil {
		return result, read.Error
	}
	result.Favorite, result.FavoriteRevision = current.Favorite, application.Revision(current.Revision)
	if current.Revision != int64(item.ExpectedFavoriteRevision) {
		return result, &application.AssetActionError{Code: "favorite_revision_conflict"}
	}
	if current.Favorite == favorite {
		return result, nil
	}
	if current.Revision == math.MaxInt64 {
		return result, domain.ErrInvalidCommand
	}
	current.Revision++
	if err := tx.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "actor_id"}, {Name: "scope_id"}, {Name: "document_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"favorite":   gorm.Expr("excluded.favorite"),
			"revision":   gorm.Expr("excluded.revision"),
			"updated_at": gorm.Expr("now()"),
		}),
	}).Create(&assetPreferenceRow{
		ActorID:    actor.ID,
		ScopeID:    actor.ScopeID,
		DocumentID: item.ID,
		Favorite:   favorite,
		Revision:   current.Revision,
	}).Error; err != nil {
		return result, err
	}
	result.Favorite, result.FavoriteRevision = favorite, application.Revision(current.Revision)
	return result, nil
}

func assetFailureCode(err error) string {
	var action *application.AssetActionError
	var revision *application.RevisionConflict
	switch {
	case errors.As(err, &action):
		return action.Code
	case errors.As(err, &revision):
		return "revision_conflict"
	case errors.Is(err, application.ErrNotFound):
		return "not_found"
	case errors.Is(err, identity.ErrForbidden):
		return "forbidden"
	case errors.Is(err, application.ErrMainCanvasRequired):
		return "main_canvas_required"
	case errors.Is(err, application.ErrMainCanvasManagedByProject):
		return "main_canvas_managed_by_project"
	case errors.Is(err, domain.ErrGraphReadOnly):
		return "canvas_graph_read_only"
	case errors.Is(err, domain.ErrInvalidCommand):
		return "invalid_request"
	default:
		return ""
	}
}

// ApplyAssetCommand stores a frozen partial receipt with all successful mutations.
// Unknown database/dependency failures abort the entire transaction, not just an item.
func (s *AssetCommandStore) ApplyAssetCommand(ctx context.Context, actor identity.Principal, key uuid.UUID, input application.AssetCommandInput) (application.AssetCommandReceipt, error) {
	result := application.AssetCommandReceipt{}
	if s == nil || s.db == nil || s.access == nil || key == uuid.Nil {
		return result, domain.ErrInvalidCommand
	}
	if err := input.Validate(); err != nil {
		return result, err
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access := s.access(tx)
		if access == nil {
			return application.ErrNotFound
		}
		write := input.Action != application.AssetCommandFavorite
		if err := access.AuthorizeAssetCommand(ctx, actor, write); err != nil {
			return err
		}
		body, err := json.Marshal(input)
		if err != nil {
			return err
		}
		hash := requestHash("canvas-assets/"+actor.OrgID.String()+"/"+actor.ScopeID.String(), body)
		found, err := replay(tx, actor.ID, key.String(), hash, &result)
		if err != nil || found {
			return err
		}
		result.Results = make([]application.AssetCommandResult, len(input.Items))
		indices := make([]int, len(input.Items))
		main := make(map[uuid.UUID]bool)
		for index, item := range input.Items {
			indices[index] = index
			var hit int
			r := tx.Table("workspace.project").
				Select("1").
				Where("initial_canvas_id = ? AND org_id = ? AND owner_scope_id = ?", item.ID, actor.OrgID, actor.ScopeID).
				Limit(1).
				Scan(&hit)
			if r.Error != nil {
				return r.Error
			}
			main[item.ID] = r.RowsAffected > 0
		}
		// Use one deterministic lock order across batch requests. Selected secondary
		// documents precede mains so project recycling cannot erase their outcome.
		sort.Slice(indices, func(i, j int) bool {
			left, right := input.Items[indices[i]].ID, input.Items[indices[j]].ID
			if input.Action == application.AssetCommandDelete && main[left] != main[right] {
				return !main[left]
			}
			return left.String() < right.String()
		})
		for _, index := range indices {
			item := input.Items[index]
			name := fmt.Sprintf("canvas_asset_%d", index)
			if err := tx.SavePoint(name).Error; err != nil {
				return err
			}
			entry := application.AssetCommandResult{ID: item.ID}
			var facts application.AssetMutationFacts
			var err error
			if s.remote == nil {
				facts, err = assetCommandFacts(tx, actor, item.ID, write)
			} else {
				facts, err = s.remoteFacts(ctx, tx, actor, item.ID, input.Action == application.AssetCommandDelete)
			}
			if err == nil {
				entry.Revision, entry.ProjectRevision = application.Revision(facts.Revision), facts.ProjectRevision
				// Recycling a main entry is a workspace lifecycle action. It may
				// delete an archived project without enabling archived content edits.
				projectWrite := write && (input.Action != application.AssetCommandDelete || !facts.IsMain)
				err = access.AuthorizeAssetProject(ctx, actor, facts.ProjectID, projectWrite)
			}
			if err == nil && write && (s.remote == nil || facts.IsMain) && facts.Revision != int64(item.ExpectedRevision) {
				err = &application.RevisionConflict{CurrentRevision: facts.Revision}
			}
			if err == nil {
				itemKey := uuid.NewSHA1(key, []byte(string(input.Action)+"/"+item.ID.String()))
				if s.remote != nil && (!facts.IsMain || !write) {
					single := input
					single.Items = []application.AssetCommandItem{item}
					entry, err = s.remote.ApplyDocumentAsset(ctx, tx, actor, facts, itemKey, single)
				} else {
					switch input.Action {
					case application.AssetCommandFavorite:
						entry, err = favoriteAsset(tx, actor, facts, item, *input.Favorite)
					case application.AssetCommandRename:
						entry, err = access.RenameAsset(ctx, actor, facts, itemKey, item, input.Name)
					case application.AssetCommandDelete:
						entry, err = access.DeleteAsset(ctx, actor, facts, itemKey, item)
					}
				}
			}
			if err != nil {
				code := assetFailureCode(err)
				if code == "" {
					return err
				}
				if err := tx.RollbackTo(name).Error; err != nil {
					return err
				}
				entry.Status, entry.Code = application.AssetCommandFailed, code
				result.Failed++
			} else {
				entry.Status = application.AssetCommandSucceeded
				result.Succeeded++
			}
			entry.ID = item.ID
			result.Results[index] = entry
		}
		return receipt(tx, actor.ID, key.String(), hash, 200, result)
	})
	return result, err
}

// AssetOwner resolves Canvas facts and persists commands outside the Backend database.
type AssetOwner interface {
	ReadMutationBinding(context.Context, uuid.UUID, bool) (application.DocumentBinding, error)
	ApplyDocumentAsset(context.Context, *gorm.DB, identity.Principal, application.AssetMutationFacts, uuid.UUID, application.AssetCommandInput) (application.AssetCommandResult, error)
}

// WithAssetOwner selects independent storage for document mutations.
func (s *AssetCommandStore) WithAssetOwner(owner AssetOwner) { s.remote = owner }

func (s *AssetCommandStore) remoteFacts(ctx context.Context, tx *gorm.DB, actor identity.Principal, id uuid.UUID, deleted bool) (application.AssetMutationFacts, error) {
	var facts application.AssetMutationFacts
	b, err := s.remote.ReadMutationBinding(ctx, id, deleted)
	if err != nil {
		return facts, err
	}
	if b.ScopeID != actor.ScopeID {
		return facts, application.ErrNotFound
	}
	read := tx.Table("workspace.project").
		Select("initial_canvas_id = ? AS is_main, revision AS project_revision", id).
		Where("id = ? AND org_id = ? AND owner_scope_id = ? AND NOT is_delete AND status IN ?",
			b.ProjectID, actor.OrgID, actor.ScopeID, []string{"active", "archived"}).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&facts)
	if read.Error != nil {
		return facts, read.Error
	}
	if read.RowsAffected != 1 {
		return facts, application.ErrNotFound
	}
	facts.ID, facts.ProjectID, facts.Revision = id, b.ProjectID, b.Revision
	return facts, nil
}

// ReadMutationBinding includes tombstones so a timed-out deletion can replay its receipt.
func (s *Store) ReadMutationBinding(ctx context.Context, id uuid.UUID) (application.DocumentBinding, error) {
	return s.readDocumentBinding(ctx, id, true)
}

// CommitAssetItem fences the authorized project and saves the item receipt alongside its mutation.
func (s *AssetCommandStore) CommitAssetItem(ctx context.Context, admission application.AccessAdmission, key uuid.UUID, input application.AssetCommandInput) (application.AssetCommandResult, error) {
	var out application.AssetCommandResult
	if key == uuid.Nil || len(input.Items) != 1 || input.Validate() != nil || input.Items[0].ID != admission.DocumentID {
		return out, domain.ErrInvalidCommand
	}
	actor, item := admission.Actor, input.Items[0]
	body, err := json.Marshal(input)
	if err != nil {
		return out, err
	}
	hash := requestHash("canvas-asset/"+admission.ProjectID.String()+"/"+actor.ScopeID.String(), body)
	ctx = application.WithAccessAdmission(ctx, admission)
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		write := input.Action != application.AssetCommandFavorite
		if err := IndependentProjectAccess(tx).AuthorizeProject(ctx, actor, admission.ProjectID, write); err != nil {
			return err
		}
		found, err := replay(tx, actor.ID, key.String(), hash, &out)
		if err != nil || found {
			return err
		}
		facts := application.AssetMutationFacts{ID: item.ID, ProjectID: admission.ProjectID}
		read := tx.Table("canvas.document").
			Select("revision, asset_collection AS collection").
			Where("id = ? AND project_id = ? AND NOT is_delete", item.ID, admission.ProjectID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&facts)
		if read.Error != nil {
			return read.Error
		}
		facts.ID, facts.ProjectID = item.ID, admission.ProjectID
		out.ID, out.Revision = item.ID, application.Revision(facts.Revision)
		switch {
		case read.RowsAffected != 1:
			err = application.ErrNotFound
		case write && item.ID == admission.Presentation.MainCanvasID:
			err = application.ErrMainCanvasManagedByProject
		case write && int64(item.ExpectedRevision) != facts.Revision:
			err = &application.RevisionConflict{CurrentRevision: facts.Revision}
		case !write:
			out, err = favoriteAsset(tx, actor, facts, item, *input.Favorite)
		case input.Action == application.AssetCommandRename:
			out, err = s.access(tx).RenameAsset(ctx, actor, facts, uuid.NewSHA1(key, []byte("rename")), item, input.Name)
		case input.Action == application.AssetCommandDelete:
			out, err = s.access(tx).DeleteAsset(ctx, actor, facts, uuid.NewSHA1(key, []byte("delete")), item)
		}
		if err != nil {
			out.Code = assetFailureCode(err)
			if out.Code == "" {
				return err
			}
			out.Status = application.AssetCommandFailed
			return err
		}
		out.Status = application.AssetCommandSucceeded
		return receipt(tx, actor.ID, key.String(), hash, 200, out)
	})
	if err != nil && out.Code != "" {
		return out, nil
	}
	return out, err
}
