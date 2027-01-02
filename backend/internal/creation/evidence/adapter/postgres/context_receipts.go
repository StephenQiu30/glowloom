package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// RunContextCurrent checks the tool results a private conversation could have carried
// into this run, including earlier turns and delegated tools. A missing client receipt
// list cannot authorize withdrawn text. Later turns cannot invalidate earlier answers.
func RunContextCurrent(db *gorm.DB, actor, org, scope, project, session, run uuid.UUID) (bool, error) {
	receipts := db.Table("agent_business.run_authorization AS a").
		Joins("JOIN agent_business.call_receipt c ON c.root_run_id = a.root_run_id").
		Where("a.session_id = ? AND a.scope->>'actor_id' = ? AND a.scope->>'org_id' = ? AND a.scope->>'scope_id' = ? AND a.scope->>'project_id' = ?",
			session, actor.String(), org.String(), scope.String(), project.String()).
		Where("a.created_at <= coalesce((SELECT created_at FROM agent_business.run_authorization WHERE root_run_id = ? AND session_id = a.session_id), 'infinity'::timestamptz)", run).
		Where("c.kind = ? AND c.status = ? AND c.name IN ?", "tool", "completed", []string{evidence.ReadTool, evidence.SearchTool}).
		Session(&gorm.Session{})

	// This runs before each SSE frame. PostgreSQL plans the whole evidence
	// view even when a conversation has never read a source. Check the same
	// scoped receipts first; a later frame can introduce a new one.
	var found int
	probe := receipts.Select("1").Limit(1).Scan(&found)
	if probe.Error != nil {
		return false, probe.Error
	}
	if probe.RowsAffected == 0 {
		return true, nil
	}
	// PostgreSQL EXCEPT compares the distinct source keys against the live
	// project once per frame. Correlated lookups re-expanded and hashed the
	// same project for every citation in every earlier turn. Never cache the
	// result across frames: either the receipts or the source can change.
	// Invalid receipts emit a null key (no live kind is null), including a
	// stale occurrence revision with zero items. A valid empty array emits none.
	required := receipts.
		Select(`item->>'kind', item->>'id', item->>'part', item->>'version'`).
		Joins(`CROSS JOIN LATERAL jsonb_array_elements(CASE
			WHEN jsonb_typeof(c.result->'items') IS DISTINCT FROM 'array'
				OR (jsonb_exists(c.result, 'occurrence_revision') AND NOT EXISTS (
					SELECT 1 FROM script.occurrence_revision rev WHERE rev.project_id = ?
						AND rev.signature = c.result->>'occurrence_revision'))
			THEN '[null]'::jsonb ELSE c.result->'items' END) item`, project)
	current := db.Table("workspace.current_project_evidence").
		Select("kind, id::text, part::text, version").
		Where("project_id = ?", project)
	res := db.Table("(? EXCEPT ?) AS missing", required, current).Select("1").Limit(1).Scan(&found)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 0, nil
}
