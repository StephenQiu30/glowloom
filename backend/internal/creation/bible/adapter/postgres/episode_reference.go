package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

// ReadEpisodeReference locks the live identity and reads its selected confirmed
// content. The caller holds the transaction while adopting the episode plan.
func ReadEpisodeReference(ctx context.Context, tx *gorm.DB, kind domain.Kind, org, project, entry, version uuid.UUID) (json.RawMessage, error) {
	query, versions, err := episodeReferenceQuery(ctx, tx, kind, org, project, entry, true)
	if err != nil {
		return nil, err
	}
	var content []byte
	err = query.Select("v.content").
		Joins("JOIN "+versions+" v ON v.id = e.confirmed_version_id AND v.entry_id = e.id").
		Where("v.id = ?", version).Row().Scan(&content)
	return content, err
}

// CheckEpisodeReference checks an already adopted identity. A newer confirmed
// version is allowed, but deletion and character redirects invalidate the pin.
func CheckEpisodeReference(ctx context.Context, tx *gorm.DB, kind domain.Kind, org, project, entry uuid.UUID, lock bool) error {
	query, _, err := episodeReferenceQuery(ctx, tx, kind, org, project, entry, lock)
	if err != nil {
		return err
	}
	var id uuid.UUID
	return query.Select("e.id").Row().Scan(&id)
}

func episodeReferenceQuery(ctx context.Context, tx *gorm.DB, kind domain.Kind, org, project, entry uuid.UUID, lock bool) (*gorm.DB, string, error) {
	head, versions, _, err := tables(kind)
	if err != nil {
		return nil, "", err
	}
	query := tx.WithContext(ctx).Table(head+" AS e").
		Where("e.id = ? AND e.project_id = ? AND e.org_id = ? AND NOT e.is_delete", entry, project, org)
	if kind == domain.KindCharacter {
		query = query.Where("e.redirect_id IS NULL")
	}
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "e"}})
	}
	return query, versions, nil
}
