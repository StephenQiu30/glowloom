package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// PackagingDigests resolves only project-owned, approved, reusable image bytes
// while holding the original media rows through commit.
type PackagingDigests func(context.Context, *gorm.DB, uuid.UUID, []uuid.UUID) (map[uuid.UUID]PackagingImage, error)

// PackagingImage pins one verified media revision to its content digest.
type PackagingImage struct {
	Revision int64
	SHA256   string
}

// ProductCatalog stores authorized product briefs and their project placements.
type ProductCatalog struct {
	db     *gorm.DB
	access func(*gorm.DB) *ProjectContentAccessStore
	images PackagingDigests
}

// NewProductCatalog connects project authorization and media checks to the catalog.
func NewProductCatalog(db *gorm.DB, access func(*gorm.DB) *ProjectContentAccessStore, images PackagingDigests) *ProductCatalog {
	return &ProductCatalog{db: db, access: access, images: images}
}

type briefRow struct {
	ID, ImageID                      uuid.UUID
	SKU, Name, BrandColor, Packaging string
	ImageRevision                    int64
	ImageSHA256                      string `gorm:"column:image_sha256"`
	ApprovedClaims                   platformdb.JSONB
	Shared                           bool
	CanManage                        bool
}

func (r briefRow) view() (app.ProductBrief, error) {
	b := app.ProductBrief{ID: r.ID, SKU: r.SKU, Name: r.Name, BrandColor: r.BrandColor, Packaging: r.Packaging, ImageID: r.ImageID, ImageRevision: r.ImageRevision, Shared: r.Shared}
	if err := json.Unmarshal(r.ApprovedClaims, &b.ApprovedClaims); err != nil {
		return app.ProductBrief{}, fmt.Errorf("decode approved claims: %w", err)
	}
	return b, nil
}

func (s *ProductCatalog) load(ctx context.Context, tx *gorm.DB, project, id, viewer uuid.UUID) ([]app.ProductBrief, error) {
	q := tx.Table("workspace.product_placement p").
		Select(`p.id, p.image_id, p.image_revision, p.image_sha256, p.brief_id <> p.id AS shared,
			(p.id = p.brief_id AND b.actor_id = ?) AS can_manage,
			b.sku, b.name, b.brand_color, b.packaging, b.approved_claims`, viewer).
		Joins("JOIN workspace.product_brief b ON p.brief_id = b.id").
		Joins("JOIN workspace.product_placement origin ON origin.id = b.id AND origin.withdrawn_at IS NULL").
		Joins("JOIN workspace.project source ON source.id = b.project_id AND source.status = ? AND NOT source.is_delete", "active").
		Where("p.project_id = ? AND p.withdrawn_at IS NULL", project)
	if id != uuid.Nil {
		q = q.Where("p.id = ?", id)
	}
	var rows []briefRow
	if err := q.Order("p.created_at DESC, p.id").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "p, origin", Raw: true}}).
		Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("read product placement: %w", err)
	}
	out := make([]app.ProductBrief, 0, len(rows))
	if len(rows) == 0 {
		return out, nil
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.ImageID)
	}
	assets, err := s.images(ctx, tx, project, ids)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		img := assets[r.ImageID]
		unavailable := img.Revision != r.ImageRevision || img.SHA256 != r.ImageSHA256
		if unavailable && !r.CanManage {
			continue
		}
		b, err := r.view()
		if err != nil {
			return nil, err
		}
		b.CanManage, b.Unavailable = r.CanManage, unavailable
		out = append(out, b)
	}
	return out, nil
}

// List returns the briefs still visible to the requesting project member.
func (s *ProductCatalog) List(ctx context.Context, actor identity.Principal, project uuid.UUID) ([]app.ProductBrief, error) {
	var out []app.ProductBrief
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := s.access(tx).Authorize(ctx, actor, project, false); err != nil {
			return err
		}
		list, err := s.load(ctx, tx, project, uuid.Nil, actor.ID)
		out = list
		return err
	})
	return out, err
}

// ReadLocked is called in a transaction which already authorized the project.
func (s *ProductCatalog) ReadLocked(ctx context.Context, tx *gorm.DB, project, id uuid.UUID) (app.ProductBrief, error) {
	if id == uuid.Nil {
		return app.ProductBrief{}, app.ErrBriefInvalid
	}
	list, err := s.load(ctx, tx, project, id, uuid.Nil)
	if err != nil {
		return app.ProductBrief{}, err
	}
	if len(list) != 1 {
		return app.ProductBrief{}, app.ErrBriefUnavailable
	}
	return list[0], nil
}

// The command key is scoped to the caller and project. Reusing it for changed
// content cannot grant access to another placement or undo a withdrawal.
func productKey(project, actor, request uuid.UUID, input any) (uuid.UUID, string, error) {
	body, err := json.Marshal(input)
	if err != nil {
		return uuid.Nil, "", fmt.Errorf("encode product request: %w", err)
	}
	digest := sha256.Sum256(body)
	return uuid.NewSHA1(project, []byte("product/"+actor.String()+"/"+request.String())), hex.EncodeToString(digest[:]), nil
}
func existingPlacement(tx *gorm.DB, id uuid.UUID, digest string) (bool, error) {
	var row struct {
		InputHash string
		Active    bool
	}
	q := tx.Table("workspace.product_placement").
		Select("input_hash, withdrawn_at IS NULL AS active").
		Where("id = ?", id).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&row)
	if q.Error != nil {
		return false, fmt.Errorf("read product command: %w", q.Error)
	}
	if q.RowsAffected == 0 {
		return false, nil
	}
	if row.InputHash != digest {
		return false, app.ErrBriefConflict
	}
	if !row.Active {
		return false, app.ErrBriefUnavailable
	}
	return true, nil
}
func (s *ProductCatalog) image(ctx context.Context, tx *gorm.DB, project, id uuid.UUID, revision int64) (string, error) {
	images, err := s.images(ctx, tx, project, []uuid.UUID{id})
	if err != nil {
		return "", err
	}
	img := images[id]
	if img.Revision != revision || len(img.SHA256) != 64 {
		return "", app.ErrBriefConflict
	}
	return img.SHA256, nil
}

// Create registers one idempotent brief with an approved packaging image.
func (s *ProductCatalog) Create(ctx context.Context, actor identity.Principal, project uuid.UUID, input app.ProductBriefInput) (app.ProductBrief, error) {
	in, err := input.Normalize()
	if err != nil {
		return app.ProductBrief{}, err
	}
	id, digest, err := productKey(project, actor.ID, in.RequestID, in)
	if err != nil {
		return app.ProductBrief{}, err
	}
	var out app.ProductBrief
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := s.access(tx).Authorize(ctx, actor, project, true); err != nil {
			return err
		}
		found, err := existingPlacement(tx, id, digest)
		if err != nil {
			return err
		}
		if !found {
			hash, err := s.image(ctx, tx, project, in.ImageID, in.ImageRevision)
			if err != nil {
				return err
			}
			claims, err := json.Marshal(in.ApprovedClaims)
			if err != nil {
				return fmt.Errorf("encode approved claims: %w", err)
			}
			if err = tx.Create(&productBriefRecord{
				ID:             id,
				ProjectID:      project,
				ActorID:        actor.ID,
				SKU:            in.SKU,
				Name:           in.Name,
				BrandColor:     in.BrandColor,
				Packaging:      in.Packaging,
				ApprovedClaims: platformdb.JSONB(claims),
			}).Error; err != nil {
				return fmt.Errorf("record product brief: %w", err)
			}
			if err = addPlacement(tx, id, id, project, actor.ID, in.ImageID, in.ImageRevision, hash, digest); err != nil {
				return err
			}
		}
		out, err = s.ReadLocked(ctx, tx, project, id)
		if err == nil {
			out.CanManage = true
		}
		return err
	})
	return out, err
}

func addPlacement(tx *gorm.DB, id, brief, project, actor, image uuid.UUID, revision int64, hash, digest string) error {
	if err := tx.Create(&productPlacementRecord{
		ID:            id,
		BriefID:       brief,
		ProjectID:     project,
		ActorID:       actor,
		ImageID:       image,
		ImageRevision: revision,
		ImageSHA256:   hash,
		InputHash:     digest,
	}).Error; err != nil {
		return fmt.Errorf("record product placement: %w", err)
	}
	return nil
}
