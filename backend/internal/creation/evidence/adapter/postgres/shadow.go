package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ShadowVector pins the legacy incarnation and source in a separate collection.
type ShadowVector struct {
	VectorID uuid.UUID
	Kind     string
	ID       uuid.UUID
	Part     int
	Version  string
}

// ReadShadowPolicyBinding resolves the candidate task identity before locking.
// Schedule must recheck the policy under the project lock before admitting it.
func ReadShadowPolicyBinding(tx *gorm.DB, project uuid.UUID) (org, generation uuid.UUID, err error) {
	err = tx.Raw("SELECT p.org_id,s.generation"+policySource, project).Row().Scan(&org, &generation)
	return org, generation, err
}

// StageShadowPage reuses existing incarnation IDs; it never promotes the old writer's receipt to an Agent acknowledgement.
func StageShadowPage(tx *gorm.DB, p Policy, limit int) ([]ShadowVector, error) {
	var rows []ShadowVector
	err := tx.Raw(`SELECT v.vector_id,v.kind,v.id,v.part,v.version
	  FROM workspace.evidence_vector_manifest v
	  JOIN workspace.current_project_evidence e ON `+currentJoin+`
	  LEFT JOIN workspace.agent_evidence_vector_manifest a ON a.vector_id=v.vector_id
	  WHERE v.project_id=? AND v.generation=? AND v.release_id=? AND v.profile=? AND v.indexed AND a.indexed IS NOT TRUE AND a.retired_at IS NULL
	  ORDER BY v.kind,v.id,v.part,v.vector_id LIMIT ? FOR SHARE OF v`,
		p.ProjectID, p.Generation, p.ReleaseID, Profile, limit).Scan(&rows).Error
	if err != nil || len(rows) == 0 {
		return rows, err
	}
	ids := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.VectorID)
	}
	err = tx.Exec(`INSERT INTO workspace.agent_evidence_vector_manifest(vector_id,project_id,org_id,generation,release_id,profile,kind,id,part,version)
	  SELECT vector_id,project_id,?,generation,release_id,profile,kind,id,part,version FROM workspace.evidence_vector_manifest
	  WHERE vector_id IN ? ON CONFLICT DO NOTHING`, p.OrgID, ids).Error
	return rows, err
}

// CommitShadowPage only accepts prepared incarnations still tied to live sources.
// An error rolls back the entire page in the caller's transaction.
func CommitShadowPage(tx *gorm.DB, p Policy, ids []uuid.UUID) error {
	result := tx.Exec(`UPDATE workspace.agent_evidence_vector_manifest a SET indexed=true
	  FROM workspace.evidence_vector_manifest v
	  JOIN workspace.current_project_evidence e ON `+currentJoin+`
	  WHERE a.vector_id=v.vector_id AND a.vector_id IN ? AND a.retired_at IS NULL AND v.indexed
	    AND (a.project_id,a.generation,a.release_id,a.profile,a.kind,a.id,a.part,a.version)=
	        (v.project_id,v.generation,v.release_id,v.profile,v.kind,v.id,v.part,v.version)
	    AND v.project_id=? AND v.generation=? AND v.release_id=? AND v.profile=?`,
		ids, p.ProjectID, p.Generation, p.ReleaseID, Profile)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != int64(len(ids)) {
		return ErrStale
	}
	return nil
}
