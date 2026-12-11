package postgres

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// ProjectLibraryText describes a live text entry in the requested project's library.
type ProjectLibraryText struct {
	Revision          int64
	Title, Hash, Body string
}

func projectLibraryText(ctx context.Context, tx *gorm.DB, org, project uuid.UUID) *gorm.DB {
	return tx.WithContext(ctx).Table("media.library_item AS i").
		Joins("JOIN media.library l ON l.id = i.library_id").
		Where("l.org_id = ? AND l.project_id = ? AND l.kind = ?", org, project, domain.LibraryProject).
		Where("i.catalog_state = ? AND i.plain_text IS NOT NULL AND i.purged_at IS NULL", domain.LibraryItemStateActive)
}

// ProjectLibraryTextIDs supplies the live text entry IDs within the caller's snapshot.
func ProjectLibraryTextIDs(ctx context.Context, tx *gorm.DB, org, project uuid.UUID) *gorm.DB {
	return projectLibraryText(ctx, tx, org, project).Select("i.id")
}

// LockProjectLibraryText holds the item through the caller's commit. The digest
// preserves the stored SHA-256 of the UTF-8 bytes. Only the indexing worker needs the body.
func LockProjectLibraryText(ctx context.Context, tx *gorm.DB, org, project, id uuid.UUID, withBody bool) (ProjectLibraryText, bool, error) {
	var row ProjectLibraryText
	fields := []string{"i.revision", "i.title", "encode(sha256(convert_to(i.plain_text,'UTF8')),'hex') AS hash"}
	if withBody {
		fields = append(fields, "i.plain_text AS body")
	}
	err := projectLibraryText(ctx, tx, org, project).Select(fields).Where("i.id = ?", id).
		Clauses(clause.Locking{Strength: clause.LockingStrengthShare, Table: clause.Table{Name: "i"}}).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return row, false, nil
	}
	return row, err == nil, err
}
