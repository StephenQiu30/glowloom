package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

// DraftSubjectVersion holds the facts from a legacy pinned subject that remain
// usable by older editor drafts.
type DraftSubjectVersion struct {
	Name, Description string
	Images            []domain.MediaFact
}

// ReadDraftSubjectVersion reads an immutable legacy version and locks its live
// head in the authorized project transaction. The table names are closed.
func ReadDraftSubjectVersion(ctx context.Context, tx *gorm.DB, project, entry, version uuid.UUID) (DraftSubjectVersion, bool, error) {
	for _, kind := range []domain.Kind{domain.KindCharacter, domain.KindLocation, domain.KindProp} {
		head, versionTable, _, err := tables(kind)
		if err != nil {
			return DraftSubjectVersion{}, false, err
		}
		var row struct{ Content []byte }
		query := fmt.Sprintf(`SELECT v.content FROM %s v JOIN %s h ON h.id = v.entry_id
			WHERE v.id = ? AND v.entry_id = ? AND v.project_id = ? AND NOT h.is_delete FOR SHARE OF h`, versionTable, head)
		read := tx.WithContext(ctx).Raw(query, version, entry, project).Scan(&row)
		if read.Error != nil {
			return DraftSubjectVersion{}, false, read.Error
		}
		if read.RowsAffected == 0 {
			continue
		}
		var content struct {
			Name, Description string
			Looks             []domain.LookContent
		}
		if err := json.Unmarshal(row.Content, &content); err != nil {
			return DraftSubjectVersion{}, false, fmt.Errorf("%w: %w", domain.ErrInvalidContent, err)
		}
		result := DraftSubjectVersion{Name: content.Name, Description: content.Description}
		for _, look := range content.Looks {
			if look.Default {
				for _, ref := range look.References {
					result.Images = append(result.Images, ref.Media)
				}
			}
		}
		return result, true, nil
	}
	return DraftSubjectVersion{}, false, nil
}
