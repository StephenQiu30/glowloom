package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ReadDraftAdoption only returns a matching, actor-owned, confirmed decision.
// The caller resolves the current access to the project and the Canvas node.
func ReadDraftAdoption(ctx context.Context, db *gorm.DB, actor application.Actor, project uuid.UUID, kind domain.Kind, source application.DraftOrigin) (*application.Receipt, error) {
	var row struct{ Response platformdb.JSONB }
	read := db.WithContext(ctx).Table("bible.command").
		Select("response").
		Where("actor_id = ? AND request_id = ? AND org_id = ? AND project_id = ? AND kind = ? AND action IN ?",
			actor.ID, source.Key(), actor.OrgID, project, kind, []string{"create", "update"}).
		Scan(&row)
	if read.Error != nil || read.RowsAffected == 0 {
		return nil, read.Error
	}
	var saved application.Receipt
	if domain.DecodeClosedJSON(row.Response, &saved) != nil || saved.Kind != kind || saved.EntryID == uuid.Nil || saved.VersionID == uuid.Nil || saved.ConfirmedVersionID == nil || *saved.ConfirmedVersionID != saved.VersionID || saved.Draft == nil || saved.Draft.CanvasID != source.CanvasID || saved.Draft.NodeID != source.NodeID || saved.Draft.CommandID != source.CommandID {
		return nil, domain.ErrCorruptHistory
	}
	return &saved, nil
}

// LockConfirmedCharacter serializes quotation and admission with edits to
// the chosen role. Historical read access is checked by the caller.
func LockConfirmedCharacter(ctx context.Context, tx *gorm.DB, org, project, entry, version uuid.UUID, revision int64) error {
	var row struct{ ID uuid.UUID }
	q := tx.WithContext(ctx).Table("bible.character").
		Select("id").
		Where("id = ? AND org_id = ? AND project_id = ? AND revision = ? AND current_version_id = ? AND confirmed_version_id = ? AND redirect_id IS NULL AND NOT is_delete",
			entry, org, project, revision, version, version).
		Clauses(clause.Locking{Strength: clause.LockingStrengthShare}).
		Scan(&row)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || row.ID != entry {
		return application.ErrConflict
	}
	return nil
}

// ReadTurnaroundAdoption recovers a confirmed image binding independently
// of the current head, which another author may already have changed.
func ReadTurnaroundAdoption(ctx context.Context, db *gorm.DB, actor application.Actor, project uuid.UUID, choice application.Turnaround) (*application.Receipt, error) {
	var row struct{ Response platformdb.JSONB }
	read := db.WithContext(ctx).Table("bible.command").
		Select("response").
		Where("actor_id = ? AND request_id = ? AND org_id = ? AND project_id = ? AND kind = ? AND action = ?",
			actor.ID, choice.Key(), actor.OrgID, project, "character", "references").
		Scan(&row)
	if read.Error != nil || read.RowsAffected == 0 {
		return nil, read.Error
	}
	var saved application.Receipt
	if domain.DecodeClosedJSON(row.Response, &saved) != nil || saved.Turnaround == nil || saved.EntryID != choice.EntryID || saved.ConfirmedVersionID == nil || *saved.ConfirmedVersionID != saved.VersionID || saved.Turnaround.Key() != choice.Key() || saved.Turnaround.AssetID != choice.AssetID || saved.Turnaround.AssetRevision != choice.AssetRevision || saved.Turnaround.OutputID == nil || choice.OutputID == nil || *saved.Turnaround.OutputID != *choice.OutputID {
		return nil, domain.ErrCorruptHistory
	}
	return &saved, nil
}
