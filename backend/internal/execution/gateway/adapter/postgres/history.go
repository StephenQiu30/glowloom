package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// PersonalHistoryFilter contains the normalized filters for original generation requests.
type PersonalHistoryFilter struct {
	AuthorID                                           uuid.UUID
	Source                                             string
	Kind, Capability, Search                           string
	CreatedFrom, CreatedBefore                         *time.Time
	CursorTime                                         time.Time
	CursorID                                           uuid.UUID
	Limit                                              int
	Ascending, FavoriteOnly                            bool
	ProcessTypes, Resolutions, Ratios, GenerationModes []string
}

// AcceptedCreation contains only the author and receipt projections needed to
// link a direct editor task. No compiled prompt or media location leaves this read.
type AcceptedCreation struct {
	AcceptedAt                  time.Time
	Capability, Mode, FirstLine string
}

// ReadAcceptedCreation requires a confirmed request, not just a quote or a
// team-visible asset. Canvas and Agent-owned tasks have separate histories.
func ReadAcceptedCreation(ctx context.Context, tx *gorm.DB, scope, actor, project, operation uuid.UUID) (AcceptedCreation, bool, error) {
	var row AcceptedCreation
	q := tx.WithContext(ctx).Table("ai.creation c").
		Select(`r.created_at AS accepted_at, q.contract->'Raw'->>'capability' AS capability,
    q.contract->'Raw'->>'mode' AS mode,
    left(c.draft#>>'{document,content,0,content,0,text}',36) AS first_line`).
		Joins("JOIN ai.request r ON r.id=c.id AND r.actor_id=c.actor_id AND r.scope_id=c.scope_id AND r.project_id=c.project_id").
		Joins("JOIN ai.quote q ON q.id=c.id").
		Joins("LEFT JOIN ai.history h ON h.request_id=c.id AND h.actor_id=c.actor_id").
		Where("c.id=? AND c.scope_id=? AND c.actor_id=? AND c.project_id=?", operation, scope, actor, project).
		Where("r.origin='creation' AND r.run_id IS NULL AND c.source->>'kind'='prompt_draft' AND c.state IN ('accepted','closed') AND h.deleted_at IS NULL").
		Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// ConversationOperationsSettled uses the same final states as editor acknowledgement.
// Missing or foreign requests do not count as reconciled.
func ConversationOperationsSettled(ctx context.Context, db *gorm.DB, scope, actor, project uuid.UUID, ids []uuid.UUID) (bool, error) {
	if len(ids) == 0 {
		return true, nil
	}
	var count int64
	err := db.WithContext(ctx).Table("ai.request").
		Where("id IN ? AND actor_id=? AND scope_id=? AND project_id=?", ids, actor, scope, project).
		Where("origin='creation' AND run_id IS NULL AND state IN ('settled','released')").
		Count(&count).Error
	return count == int64(len(ids)), err
}

// HistoryEntry identifies the caller's original request and current personal metadata.
type HistoryEntry struct {
	ID, ProjectID, AuthorID uuid.UUID
	AuthorName, SourceKind  string
	Writable                bool
	Revision                int64
	Favorite                bool
}

// ReadHistoryProject resolves a creation belonging to the selected actor and scope.
func ReadHistoryProject(ctx context.Context, tx *gorm.DB, id, scope, actor uuid.UUID) (uuid.UUID, bool, error) {
	var row struct{ ProjectID uuid.UUID }
	q := tx.WithContext(ctx).Table("ai.creation").Select("project_id").
		Where("id = ? AND scope_id = ? AND actor_id = ?", id, scope, actor).Find(&row)
	return row.ProjectID, q.RowsAffected == 1, q.Error
}

// ListPersonalHistory selects and paginates rows in the same statement as their metadata.
// projects is the Workspace projection of readable project IDs.
func ListPersonalHistory(ctx context.Context, tx, projects, names *gorm.DB, actor, scope uuid.UUID, filter PersonalHistoryFilter) ([]HistoryEntry, error) {
	const source = `CASE WHEN r.origin IN ('agent_creation','agent') THEN 'agent'
		WHEN c.source->>'shot_id' IS NOT NULL THEN 'drama'
		WHEN c.source->>'canvas_id' IS NOT NULL THEN 'canvas'
		WHEN p.independent_media THEN 'home' ELSE 'drama' END`
	q := tx.WithContext(ctx).Table("ai.creation AS c").
		Select(`c.id,c.project_id,c.actor_id AS author_id,n.display_name AS author_name,`+source+` AS source_kind,
			coalesce(m.revision,0) AS revision,coalesce(m.favorite,false) AS favorite,
			(s.kind='personal' OR (t.status='active' AND NOT t.governance_blocked AND tm.status='active' AND tm.role IN ('team_owner','team_admin','member'))) AS writable`).
		Joins("JOIN workspace.creation_scope s ON s.id=c.scope_id").
		Joins("LEFT JOIN workspace.team t ON t.id=s.team_id").
		Joins("LEFT JOIN workspace.team_member tm ON tm.team_id=t.id AND tm.user_id=?", actor).
		Joins("LEFT JOIN (?) n ON n.id=c.actor_id", names).
		Joins("JOIN ai.request r ON r.id = c.id").
		Joins("JOIN ai.quote q ON q.id = c.id").
		Joins("JOIN (?) AS p ON p.id = c.project_id", projects).
		Joins("LEFT JOIN ai.history m ON m.request_id = c.id AND m.actor_id = ?", actor).
		Where("c.scope_id = ? AND m.deleted_at IS NULL AND (c.actor_id=? OR (s.kind='team' AND tm.status='active' AND r.state='settled'))", scope, actor)
	if filter.AuthorID != uuid.Nil {
		q = q.Where("c.actor_id=?", filter.AuthorID)
	}
	if filter.Source != "" {
		q = q.Where(source+"=?", filter.Source)
	}
	const capability = "COALESCE(r.contract->>'capability','text.generate')"
	if filter.Capability != "" {
		q = q.Where(capability+" = ?", filter.Capability)
	}
	if filter.Kind != "" {
		kind := filter.Kind
		if kind == "document" {
			kind = "text"
		}
		q = q.Where(capability+" LIKE ?", kind+".%")
	}
	if filter.Search != "" {
		q = q.Where("strpos(lower(concat_ws(' ',r.contract->>'name',n.display_name, CASE WHEN c.actor_id=? THEN c.presentation->>'final_prompt' END)),lower(?)) > 0", actor, filter.Search)
	}
	if filter.FavoriteOnly {
		q = q.Where("COALESCE(m.favorite,false)")
	}
	if filter.CreatedFrom != nil {
		q = q.Where("c.created_at >= ?", *filter.CreatedFrom)
	}
	if filter.CreatedBefore != nil {
		q = q.Where("c.created_at < ?", *filter.CreatedBefore)
	}
	if len(filter.Resolutions) != 0 {
		q = q.Where("COALESCE(q.contract->'Raw'->'params'->>'resolution','') IN ?", filter.Resolutions)
	}
	if len(filter.Ratios) != 0 {
		q = q.Where("COALESCE(q.contract->'Raw'->'params'->>'ratio',q.contract->'Raw'->'params'->>'aspect_ratio','') IN ?", filter.Ratios)
	}
	if len(filter.GenerationModes) != 0 {
		q = q.Where("COALESCE(q.contract->'Raw'->>'mode','text_to_text') IN ?", filter.GenerationModes)
	}
	if len(filter.ProcessTypes) != 0 {
		q = q.Where("false")
	}
	if filter.CursorID != uuid.Nil {
		// Tuple comparison preserves the stable cursor for equal creation times.
		if filter.Ascending {
			q = q.Where("(c.created_at,c.id) > (?,?::uuid)", filter.CursorTime, filter.CursorID)
		} else {
			q = q.Where("(c.created_at,c.id) < (?,?::uuid)", filter.CursorTime, filter.CursorID)
		}
	}
	var entries []HistoryEntry
	err := q.Order(clause.OrderByColumn{Column: clause.Column{Table: "c", Name: "created_at"}, Desc: !filter.Ascending}).
		Order(clause.OrderByColumn{Column: clause.Column{Table: "c", Name: "id"}, Desc: !filter.Ascending}).
		Limit(filter.Limit + 1).Find(&entries).Error
	return entries, err
}

func historyMetadata(ctx context.Context, tx *gorm.DB, request, actor uuid.UUID) *gorm.DB {
	return tx.WithContext(ctx).Table("ai.history").Where("request_id = ? AND actor_id = ?", request, actor)
}

// HistoryRevision holds the editor's optimistic revision and deletion state.
type HistoryRevision struct {
	Revision  int64
	DeletedAt *time.Time
}

// LockHistoryMetadata initializes and locks the caller's independent metadata.
func LockHistoryMetadata(ctx context.Context, tx *gorm.DB, request, actor uuid.UUID) (HistoryRevision, error) {
	var row HistoryRevision
	if err := tx.WithContext(ctx).Table("ai.history").Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{"request_id": request, "actor_id": actor}).Error; err != nil {
		return row, err
	}
	err := historyMetadata(ctx, tx, request, actor).Select("revision", "deleted_at").
		Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate}).Take(&row).Error
	return row, err
}

// UpdateHistoryMetadata updates the already-locked metadata and advances its revision.
func UpdateHistoryMetadata(ctx context.Context, tx *gorm.DB, request, actor uuid.UUID, favorite *bool, deletedAt *time.Time) error {
	values := map[string]any{"revision": gorm.Expr("revision + 1")}
	if deletedAt != nil {
		values["deleted_at"] = *deletedAt
	} else {
		values["favorite"] = favorite
	}
	return historyMetadata(ctx, tx, request, actor).Updates(values).Error
}
