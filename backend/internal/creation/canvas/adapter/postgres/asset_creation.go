package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type assetCreationReceiptRow struct {
	ActorID      uuid.UUID        `gorm:"column:actor_id"`
	ScopeID      uuid.UUID        `gorm:"column:scope_id"`
	IdemKey      uuid.UUID        `gorm:"column:idem_key"`
	RequestHash  string           `gorm:"column:request_hash"`
	ProjectID    uuid.UUID        `gorm:"column:project_id"`
	DocumentID   uuid.UUID        `gorm:"column:document_id"`
	ResponseBody platformdb.JSONB `gorm:"column:response_body"`
}

func (assetCreationReceiptRow) TableName() string { return "canvas.asset_creation_receipt" }

// AssetCreationFactory supplies transaction-bound workspace ownership.
type AssetCreationFactory func(*gorm.DB) application.AssetCreationAccess

// AssetCreationStore owns atomic direct asset creation and its immutable replay.
type AssetCreationStore struct {
	db     *gorm.DB
	access AssetCreationFactory
}

// NewAssetCreationStore injects the database and owning-project creation capability.
func NewAssetCreationStore(db *gorm.DB, access AssetCreationFactory) *AssetCreationStore {
	return &AssetCreationStore{db: db, access: access}
}

// CreateAsset reuses workspace's project/main-canvas creation under the outer receipt.
func (s *AssetCreationStore) CreateAsset(ctx context.Context, actor identity.Principal, key uuid.UUID, input application.AssetCreationInput) (application.CreatedAssetCanvas, error) {
	var result application.CreatedAssetCanvas
	input, err := application.NormalizeAssetCreation(input)
	if err != nil {
		return result, err
	}
	if s == nil || s.db == nil || s.access == nil || key == uuid.Nil {
		return result, domain.ErrInvalidCommand
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access := s.access(tx)
		if access == nil {
			return application.ErrNotFound
		}
		if err := access.AuthorizeAssetCreation(ctx, actor); err != nil {
			return err
		}
		body, err := json.Marshal(input)
		if err != nil {
			return err
		}
		hash := requestHash("POST /api/canvas-assets/"+actor.OrgID.String()+"/"+actor.ScopeID.String(), body)
		// Keep the existing global actor/key conflict guard, then consult our
		// durable creation receipt even after the common 24-hour cache expires.
		_, err = replay(tx, actor.ID, key.String(), hash, &result)
		if err != nil {
			return err
		}
		var recorded struct {
			RequestHash  string
			ResponseBody []byte
			ScopeID      uuid.UUID
			ProjectID    uuid.UUID
			DocumentID   uuid.UUID
		}
		read := tx.Table("canvas.asset_creation_receipt").
			Select("request_hash, response_body, scope_id, project_id, document_id").
			Where("actor_id = ? AND idem_key = ?", actor.ID, key).
			Scan(&recorded)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected == 1 {
			if recorded.RequestHash != hash || recorded.ScopeID != actor.ScopeID {
				return application.ErrIdempotencyConflict
			}
			if err := json.Unmarshal(recorded.ResponseBody, &result); err != nil {
				return err
			}
			if result.ID != recorded.DocumentID || result.ProjectID != recorded.ProjectID || result.Name != input.Name || result.Kind != input.Kind || result.TemplateKey != input.TemplateKey || result.Collection != "current" || result.Revision != 1 || result.ProjectRevision != 1 || result.IsTemplate {
				return domain.ErrInvalidCommand
			}
			var hit int
			vis := tx.Table("workspace.project AS p").
				Select("1").
				Joins("JOIN canvas.document AS d ON d.id = p.initial_canvas_id AND d.project_id = p.id").
				Where("p.id = ? AND d.id = ? AND p.org_id = ? AND p.owner_scope_id = ? AND NOT p.is_delete AND NOT d.is_delete",
					result.ProjectID, result.ID, actor.OrgID, actor.ScopeID).
				Limit(1).
				Scan(&hit)
			if vis.Error != nil {
				return vis.Error
			}
			if vis.RowsAffected == 0 {
				return application.ErrNotFound
			}
			return nil
		}
		if domain.IsRetiredSystemAssetTemplate(input.TemplateKey) {
			return domain.ErrInvalidCommand
		}
		projectKey := uuid.NewSHA1(key, []byte("canvas-assets/owning-project"))
		project, err := access.CreateAssetProject(ctx, actor, projectKey, input.Name)
		if err != nil {
			return err
		}
		if project.ProjectID == uuid.Nil || project.CanvasID == uuid.Nil {
			return domain.ErrInvalidCommand
		}
		var hit int
		m := tx.Table("workspace.project AS p").
			Select("1").
			Joins("JOIN canvas.document AS d ON d.id = p.initial_canvas_id AND d.project_id = p.id").
			Where("p.id = ? AND d.id = ? AND p.org_id = ? AND p.owner_scope_id = ? AND p.owner_id = ? AND p.status = ? AND NOT p.is_delete AND NOT d.is_delete AND p.revision = 1 AND d.revision = 1 AND d.asset_collection = ?",
				project.ProjectID, project.CanvasID, actor.OrgID, actor.ScopeID, actor.ID, "active", "current").
			Limit(1).
			Scan(&hit)
		if m.Error != nil {
			return m.Error
		}
		if m.RowsAffected == 0 {
			return application.ErrNotFound
		}
		if err := seedAssetGraph(tx, actor, key, project, input); err != nil {
			return err
		}
		result = application.CreatedAssetCanvas{ID: project.CanvasID, ProjectID: project.ProjectID, Name: input.Name, Kind: input.Kind, Collection: "current", Revision: 1, ProjectRevision: 1, TemplateKey: input.TemplateKey, IsTemplate: false}
		if input.Studio != nil {
			draftID, err := access.SaveStudioDraft(ctx, actor, project.ProjectID, key, *input.Studio)
			if err != nil {
				return err
			}
			result.StudioDraftID = &draftID
		}
		response, err := json.Marshal(result)
		if err != nil {
			return err
		}
		if err := tx.Create(&assetCreationReceiptRow{
			ActorID:      actor.ID,
			ScopeID:      actor.ScopeID,
			IdemKey:      key,
			RequestHash:  hash,
			ProjectID:    result.ProjectID,
			DocumentID:   result.ID,
			ResponseBody: platformdb.JSONB(response),
		}).Error; err != nil {
			return err
		}
		if err := receipt(tx, actor.ID, key.String(), hash, 201, result); err != nil {
			return fmt.Errorf("record asset creation: %w", err)
		}
		return nil
	})
	return result, err
}

func seedAssetGraph(tx *gorm.DB, actor identity.Principal, key uuid.UUID, project application.AssetProject, input application.AssetCreationInput) error {
	before, err := load(tx, project.CanvasID, true)
	if err != nil {
		return err
	}
	if len(before.Nodes) != 0 || len(before.Edges) != 0 {
		return domain.ErrInvalidCommand
	}
	if err := tx.Table("canvas.document").Where("id = ?", project.CanvasID).Update("kind", input.Kind).Error; err != nil {
		return err
	}
	before.Kind = input.Kind
	if input.TemplateKey != "" {
		candidate, err := domain.ApplySystemAssetTemplate(before, input.TemplateKey)
		if err != nil {
			return err
		}
		if err := advanceContentVersions(before, &candidate.Document); err != nil {
			return err
		}
		if err := saveGraph(tx, before, candidate.Document); err != nil {
			return err
		}
		if err := saveInputs(tx, actor.ID, candidate.Inputs); err != nil {
			return err
		}
		if err := savedAudit(tx, actor, candidate.Document, key.String()); err != nil {
			return err
		}
	}
	if err := changed(tx, actor, project.CanvasID, project.ProjectID, 1); err != nil {
		return err
	}
	return nil
}

func seedRegisteredAsset(tx *gorm.DB, r application.ProjectRegistration) error {
	seed := r.Seed
	actor := identity.Principal{ID: seed.ActorID, OrgID: r.OrgID, ScopeID: r.ScopeID}
	input, err := application.NormalizeAssetCreation(application.AssetCreationInput{Name: r.Name, Kind: seed.Kind, TemplateKey: seed.TemplateKey})
	if err != nil || seed.ActorID == uuid.Nil || seed.Key == uuid.Nil || len(seed.RequestHash) != 64 || domain.IsRetiredSystemAssetTemplate(seed.TemplateKey) {
		return application.ErrServiceConflict
	}
	project := application.AssetProject{ProjectID: r.ProjectID, CanvasID: r.CanvasID}
	if err := seedAssetGraph(tx, actor, seed.Key, project, input); err != nil {
		return err
	}
	result := application.CreatedAssetCanvas{ID: r.CanvasID, ProjectID: r.ProjectID, Name: r.Name, Kind: input.Kind, TemplateKey: input.TemplateKey, Collection: "current", Revision: 1, ProjectRevision: 1}
	body, err := json.Marshal(result)
	if err != nil {
		return err
	}
	return tx.Create(&assetCreationReceiptRow{
		ActorID:      actor.ID,
		ScopeID:      actor.ScopeID,
		IdemKey:      seed.Key,
		RequestHash:  seed.RequestHash,
		ProjectID:    r.ProjectID,
		DocumentID:   r.CanvasID,
		ResponseBody: platformdb.JSONB(body),
	}).Error
}
