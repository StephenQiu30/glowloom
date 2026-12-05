package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// AgentIndexPassage holds a Go-allocated incarnation and its live source input.
type AgentIndexPassage struct {
	Passage  `gorm:"embedded"`
	VectorID uuid.UUID
}

// PrepareAgentPassage stages a missing source directly from the current evidence
// view and allocates an incarnation for this generation.
func PrepareAgentPassage(tx *gorm.DB, p Policy, epoch int64) (AgentIndexPassage, error) {
	var row AgentIndexPassage
	found := tx.Raw(`SELECT e.kind,e.id,e.part,e.version,e.text,v.vector_id
	  FROM (SELECT project_id,kind,id,part,version,`+passageText+` AS text
	        FROM workspace.current_project_evidence WHERE project_id=? AND `+eligible+`) e
	  LEFT JOIN workspace.agent_evidence_vector_manifest v ON `+currentJoin+`
	    AND v.org_id=? AND v.generation=? AND v.release_id=? AND v.profile=? AND v.retired_at IS NULL
	  WHERE v.indexed IS NOT TRUE
	  ORDER BY coalesce(v.prepared_epoch=?,false) DESC,v.prepared_at NULLS FIRST,e.kind,e.id,e.part LIMIT 1`,
		p.ProjectID, evidence.EmbeddingKinds(), p.OrgID, p.Generation, p.ReleaseID, Profile, epoch).Scan(&row)
	if found.Error != nil || row.ID == uuid.Nil {
		return row, found.Error
	}
	if row.VectorID != uuid.Nil {
		updated := tx.Exec(`UPDATE workspace.agent_evidence_vector_manifest SET prepared_epoch=?,prepared_at=clock_timestamp() WHERE vector_id=? AND retired_at IS NULL`, epoch, row.VectorID)
		if updated.Error != nil {
			return AgentIndexPassage{}, updated.Error
		}
		if updated.RowsAffected != 1 {
			return AgentIndexPassage{}, ErrStale
		}
		return row, nil
	}
	row.VectorID = uuid.New()
	err := tx.Exec(`INSERT INTO workspace.agent_evidence_vector_manifest
	  (vector_id,project_id,org_id,generation,release_id,profile,kind,id,part,version,prepared_epoch)
	  VALUES(?,?,?,?,?,?,?,?,?,?,?)`, row.VectorID, p.ProjectID, p.OrgID, p.Generation, p.ReleaseID, Profile,
		row.Kind, row.ID, row.Part, row.Version, epoch).Error
	return row, err
}

// CheckPreparedAgentPassage prevents an authorized lease from buying embeddings
// for other sources without first staging a write in this generation.
func CheckPreparedAgentPassage(tx *gorm.DB, p Policy, ref evidence.Reference, epoch int64) error {
	var row struct{ VectorID uuid.UUID }
	result := tx.Raw(`SELECT vector_id FROM workspace.agent_evidence_vector_manifest
	  WHERE project_id=? AND org_id=? AND generation=? AND release_id=? AND profile=?
	    AND kind=? AND id=? AND part=? AND version=? AND retired_at IS NULL AND prepared_epoch=? FOR SHARE`,
		p.ProjectID, p.OrgID, p.Generation, p.ReleaseID, Profile, ref.Kind, ref.ID, ref.Part, ref.Version, epoch).Scan(&row)
	if result.Error != nil {
		return result.Error
	}
	if row.VectorID == uuid.Nil {
		return ErrStale
	}
	return nil
}

// ChangeIndexWriter fences old work and clears the active read pointer, without
// touching sources or the allowance. The caller holds the project writer lock.
func ChangeIndexWriter(tx *gorm.DB, p Policy, writer string, generation uuid.UUID) error {
	result := tx.Exec(`UPDATE workspace.evidence_semantic_policy
	  SET index_writer=?,generation=?,active_release_id=NULL,active_profile=''
	  WHERE project_id=? AND generation=? AND enabled`, writer, generation, p.ProjectID, p.Generation)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrStale
	}
	return nil
}

// CommitAgentPage only accepts prepared incarnations still tied to live sources.
// An error rolls back the entire page in the caller's transaction.
func CommitAgentPage(tx *gorm.DB, p Policy, ids []uuid.UUID, epoch int64) error {
	statement := `UPDATE workspace.agent_evidence_vector_manifest v SET indexed=true
	  FROM workspace.current_project_evidence e
	  WHERE ` + currentJoin + ` AND v.vector_id IN ? AND v.retired_at IS NULL
	    AND v.project_id=? AND v.org_id=? AND v.generation=? AND v.release_id=? AND v.profile=? AND v.prepared_epoch=?`
	args := []any{ids, p.ProjectID, p.OrgID, p.Generation, p.ReleaseID, Profile, epoch}
	result := tx.Exec(statement, args...)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != int64(len(ids)) {
		return ErrStale
	}
	return nil
}
