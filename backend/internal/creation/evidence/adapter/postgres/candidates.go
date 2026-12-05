package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// AgentCandidate pins an acknowledged incarnation and its current source.
type AgentCandidate struct {
	VectorID uuid.UUID
	Kind     string
	ID       uuid.UUID
	Part     int
	Version  string
}

// ValidateAgentCandidates joins acknowledged vector IDs back to exact current sources.
// Its caller must first authorize the project and lock its live policy.
func ValidateAgentCandidates(tx *gorm.DB, p Policy, ids []uuid.UUID, kinds []string) ([]AgentCandidate, error) {
	if !p.QueryReady() || len(ids) == 0 {
		return nil, nil
	}
	if len(kinds) == 0 {
		kinds = evidence.EmbeddingKinds()
	}
	var rows []AgentCandidate
	err := tx.Raw(`SELECT v.vector_id,v.kind,v.id,v.part,v.version
	  FROM workspace.agent_evidence_vector_manifest v
	  JOIN workspace.current_project_evidence e ON `+currentJoin+`
	  WHERE v.project_id=? AND v.org_id=? AND v.generation=? AND v.release_id=? AND v.profile=?
	    AND v.indexed AND v.retired_at IS NULL AND v.vector_id IN ? AND v.kind IN ? FOR SHARE OF v`,
		p.ProjectID, p.OrgID, p.Generation, *p.ActiveReleaseID, p.ActiveProfile, ids, kinds).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]AgentCandidate, len(rows))
	for _, row := range rows {
		byID[row.VectorID] = row
	}
	ordered := make([]AgentCandidate, 0, len(rows))
	for _, id := range ids {
		if row, ok := byID[id]; ok {
			ordered = append(ordered, row)
		}
	}
	return ordered, nil
}

// ReadAgentCandidate retains the vector fence and the exact source pin in the
// same authorized transaction that publishes the ordinary evidence receipt.
func ReadAgentCandidate(tx *gorm.DB, project, vector uuid.UUID, ref evidence.Reference) (evidence.Result, error) {
	unavailable := evidence.Result{Status: "unavailable", Items: []evidence.Item{}}
	ref, err := ref.Normalize()
	if err != nil || ref.Version == "" || vector == uuid.Nil {
		return unavailable, evidence.ErrInvalid
	}
	p, err := ReadPolicy(tx, project)
	if err != nil {
		return unavailable, err
	}
	accepted, err := ValidateAgentCandidates(tx, p, []uuid.UUID{vector}, nil)
	if err != nil || len(accepted) != 1 {
		return unavailable, err
	}
	v := accepted[0]
	if (evidence.Reference{Kind: v.Kind, ID: v.ID, Part: v.Part, Version: v.Version}) != ref {
		return unavailable, nil
	}
	return Read(tx, project, ref)
}
