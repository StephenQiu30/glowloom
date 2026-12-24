package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// EpisodeProductionHead pins the formal episode and its current source range.
type EpisodeProductionHead struct {
	VersionID, CanvasID uuid.UUID
	Title               string
	Start, End          int
	StructureID         *uuid.UUID
	Spans               []byte
}

// ReadEpisodeProductionHead reads the current or explicitly retained formal
// episode. The caller supplies an authorized live binding with project_id and
// canvas_id. With lock enabled, both projections hold their rows in the caller transaction.
func ReadEpisodeProductionHead(ctx context.Context, db, binding *gorm.DB, project, org, id uuid.UUID, lock bool) (EpisodeProductionHead, error) {
	var h EpisodeProductionHead
	q := db.WithContext(ctx).Table("script.episode AS e").
		Select("e.script_version_id, binding.canvas_id, e.title, e.span_start, e.span_end, e.confirmed_structure_id, v.source_spans").
		Joins("JOIN (?) AS binding ON binding.project_id = e.project_id", binding).
		Joins("JOIN script.project_state s ON s.project_id = e.project_id").
		Joins("JOIN script.version_head vh ON vh.version_id = COALESCE(s.adopted_version_id, s.draft_version_id) AND vh.confirmed_split_set_id IS NOT NULL").
		Joins("JOIN script.script_version v ON v.id = e.script_version_id AND v.project_id = e.project_id").
		Where("e.id = ? AND e.project_id = ? AND e.org_id = ? AND NOT e.is_delete", id, project, org).
		Where(`((e.script_version_id = vh.version_id AND vh.confirmed_split_set_id = e.split_set_id) OR
			(SELECT sc.episodes FROM script.split_confirmation sc WHERE sc.org_id = e.org_id AND sc.project_id = e.project_id AND sc.version_id = vh.version_id AND sc.formal_set_id = vh.confirmed_split_set_id ORDER BY sc.revision DESC LIMIT 1) @> jsonb_build_array(jsonb_build_object('id', e.id)))`)
	if lock {
		q = q.Clauses(clause.Locking{Strength: clause.LockingStrengthShare, Table: clause.Table{Name: "e,s,vh", Raw: true}})
	}
	err := q.Row().Scan(&h.VersionID, &h.CanvasID, &h.Title, &h.Start, &h.End, &h.StructureID, &h.Spans)
	return h, err
}

// ReadEpisodeStructureDocument reads the frozen structure for an authorized project.
func ReadEpisodeStructureDocument(ctx context.Context, db *gorm.DB, project, id uuid.UUID) (domain.StructureDocument, error) {
	var structure domain.StructureDocument
	var raw []byte
	if err := db.WithContext(ctx).Table("script.episode_structure").Select("document").
		Where("id = ? AND project_id = ?", id, project).Row().Scan(&raw); err != nil {
		return structure, err
	}
	err := json.Unmarshal(raw, &structure)
	return structure, err
}
