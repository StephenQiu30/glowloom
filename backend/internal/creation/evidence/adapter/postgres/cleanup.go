package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// RecheckAgentVectors rotates through live entries in bounded pages, independent
// of the original indexing actor and of the legacy writer's sweep progress.
func RecheckAgentVectors(tx *gorm.DB, limit int) (int64, error) {
	// Match the old writer's release cutover: a transient route outage does
	// not retire the last active release while candidate reads are blocked.
	result := tx.Exec(`WITH due AS (
	    SELECT vector_id FROM workspace.agent_evidence_vector_manifest
	    WHERE retired_at IS NULL AND next_check_at <= clock_timestamp()
	    ORDER BY next_check_at,vector_id LIMIT ? FOR UPDATE SKIP LOCKED
	  ), checked AS (
	    SELECT v.vector_id,
	      EXISTS (SELECT 1 FROM workspace.project p
	        JOIN workspace.evidence_semantic_policy s ON s.project_id=p.id
	        LEFT JOIN ai.available_model m ON m.capability='text.embed' AND m.name=p.default_models->>'text.embed'
	        WHERE p.id=v.project_id AND p.org_id=v.org_id AND NOT p.is_delete AND p.status='active'
	          AND s.enabled AND s.generation=v.generation
		          AND (m.id=v.release_id OR s.active_release_id=v.release_id) AND v.profile=?)
	      AND EXISTS (SELECT 1 FROM workspace.evidence_vector_manifest legacy WHERE legacy.vector_id=v.vector_id)
	      AND EXISTS (SELECT 1 FROM workspace.current_project_evidence e WHERE `+currentJoin+`) AS live
	    FROM due JOIN workspace.agent_evidence_vector_manifest v USING (vector_id)
	  ) UPDATE workspace.agent_evidence_vector_manifest v
	    SET retired_at=CASE WHEN checked.live THEN NULL ELSE clock_timestamp() END,
	        next_check_at=clock_timestamp()+CASE WHEN checked.live THEN interval '10 minutes' ELSE interval '2 minutes' END
	    FROM checked WHERE v.vector_id=checked.vector_id AND v.retired_at IS NULL`, limit, Profile)
	return result.RowsAffected, result.Error
}

// DueAgentVectorCleanup returns one page from a single immutable vector scope.
func DueAgentVectorCleanup(tx *gorm.DB, limit int) (evidence.VectorScope, []uuid.UUID, error) {
	var rows []struct {
		evidence.VectorScope `gorm:"embedded"`
		VectorID             uuid.UUID
	}
	const due = "retired_at IS NOT NULL AND next_check_at <= clock_timestamp()"
	err := tx.Raw(`WITH oldest AS (
	    SELECT org_id,project_id,generation,release_id,profile FROM workspace.agent_evidence_vector_manifest
	    WHERE `+due+` ORDER BY next_check_at,vector_id LIMIT 1
	  ) SELECT org_id,project_id,generation,release_id,profile,vector_id
	    FROM workspace.agent_evidence_vector_manifest JOIN oldest USING(org_id,project_id,generation,release_id,profile)
	    WHERE `+due+` ORDER BY next_check_at,vector_id LIMIT ?`, limit).Scan(&rows).Error
	if err != nil || len(rows) == 0 {
		return evidence.VectorScope{}, nil, err
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.VectorID)
	}
	return rows[0].VectorScope, ids, nil
}

// RecordAgentVectorCleanup retains tombstones for another pass; Milvus may
// acknowledge deletion before a previously dispatched upsert becomes visible.
func RecordAgentVectorCleanup(tx *gorm.DB, ids []uuid.UUID, next time.Time, deleted bool) error {
	updates := map[string]any{"next_check_at": next}
	if deleted {
		updates["last_deleted_at"] = gorm.Expr("clock_timestamp()")
	}
	return tx.Table("workspace.agent_evidence_vector_manifest").Where("vector_id IN ? AND retired_at IS NOT NULL", ids).Updates(updates).Error
}
