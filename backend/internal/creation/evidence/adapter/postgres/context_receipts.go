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
		Select("1").
		Joins("JOIN agent_business.call_receipt c ON c.root_run_id = a.root_run_id").
		Where("a.session_id = ? AND a.scope->>'actor_id' = ? AND a.scope->>'org_id' = ? AND a.scope->>'scope_id' = ? AND a.scope->>'project_id' = ?",
			session, actor.String(), org.String(), scope.String(), project.String()).
		Where("a.created_at <= coalesce((SELECT created_at FROM agent_business.run_authorization WHERE root_run_id = ? AND session_id = a.session_id), 'infinity'::timestamptz)", run).
		Where("c.kind = ? AND c.status = ? AND c.name IN ?", "tool", "completed", []string{evidence.ReadTool, evidence.SearchTool}).
		Limit(1).
		Session(&gorm.Session{})

	// This runs before each SSE frame. PostgreSQL plans the whole evidence
	// view even when a conversation has never read a source. Check the same
	// scoped receipts first; a later frame can introduce a new one.
	var found int
	probe := receipts.Scan(&found)
	if probe.Error != nil {
		return false, probe.Error
	}
	if probe.RowsAffected == 0 {
		return true, nil
	}
	res := receipts.
		Where(`(jsonb_typeof(c.result->'items') IS DISTINCT FROM 'array'
			OR (jsonb_exists(c.result, 'occurrence_revision') AND NOT EXISTS (
				SELECT 1 FROM script.occurrence_revision rev WHERE rev.project_id = ?
					AND rev.signature = c.result->>'occurrence_revision'))
			OR EXISTS (
				SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.result->'items') = 'array' THEN c.result->'items' ELSE '[]'::jsonb END) item
				WHERE NOT EXISTS (SELECT 1 FROM workspace.current_project_evidence e
					WHERE e.project_id = ? AND e.kind = item->>'kind' AND e.id::text = item->>'id'
					AND e.part::text = item->>'part' AND e.version = item->>'version')))`, project, project).
		Scan(&found)
	if res.Error != nil {
		return false, res.Error
	}
	return res.RowsAffected == 0, nil
}
