package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// PolicyStatus is the operator view of one project's policy, usage, and index progress.
type PolicyStatus struct {
	Enabled, Ready                         bool
	ModelKey                               string
	Generation, ReleaseID, ActiveReleaseID *uuid.UUID
	LimitCredits, Held, Spent, Indexed     int64
	ActiveProfile, IndexWriter             string
	UnknownRequests                        int64
	WorkerFailed                           bool
}

// ReadPolicyStatus reads a single snapshot, including projects with no enabled policy.
func ReadPolicyStatus(db *gorm.DB, project uuid.UUID) (PolicyStatus, error) {
	var row struct {
		PolicyStatus  `gorm:"embedded"`
		ProjectActive bool
	}
	err := db.Raw(`SELECT coalesce(s.enabled,false) AS enabled,coalesce(p.default_models->>'text.embed','') AS model_key,
 (`+policyProjectActive+`) AS project_active,
 s.generation,m.id AS release_id,s.active_release_id,s.active_profile,s.index_writer,s.limit_credits,coalesce(b.held,0) AS held,coalesce(b.spent,0) AS spent,
 CASE s.index_writer
	 WHEN 'agent' THEN (SELECT count(*) FROM workspace.agent_evidence_vector_manifest v JOIN workspace.current_project_evidence e ON `+currentJoin+`
	   WHERE v.project_id=s.project_id AND v.release_id=m.id AND v.generation=s.generation AND v.indexed AND v.retired_at IS NULL)
	 ELSE 0 END AS indexed,
 (SELECT count(*) FROM ai.request r WHERE r.project_id=s.project_id AND r.run_id=s.budget_id AND r.state='unknown') AS unknown_requests,
 EXISTS(SELECT 1 FROM infra.task_work w WHERE w.service_owner=infra.runtime_owner() AND w.kind='project.evidence_agent_index' AND w.business_id=s.generation::text AND w.failed_at IS NOT NULL) AS worker_failed
 FROM workspace.project p LEFT JOIN workspace.evidence_semantic_policy s ON s.project_id=p.id
 `+policyModelJoin+`
 LEFT JOIN ai.budget b ON b.scope_id=p.owner_scope_id AND b.id=s.budget_id WHERE p.id=?`, project).Scan(&row).Error
	if err != nil {
		return PolicyStatus{}, err
	}
	if row.Enabled && row.ProjectActive && row.ReleaseID != nil {
		p := Policy{ReleaseID: *row.ReleaseID, ActiveReleaseID: row.ActiveReleaseID, ActiveProfile: row.ActiveProfile, IndexWriter: row.IndexWriter}
		row.Ready = p.QueryReady()
	}
	return row.PolicyStatus, nil
}
