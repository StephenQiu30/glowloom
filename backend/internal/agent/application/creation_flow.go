package application

import (
	"bytes"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// FlowSource is the Canvas version chosen by the author. The plan and its
// instructions belong to Agent and are covered by the admission content hash.
type FlowSource struct {
	CanvasID  uuid.UUID `json:"canvas_id"`
	Revision  int64     `json:"revision,string"`
	CommitSeq int64     `json:"commit_seq,string"`
}

// ReadFlowSource validates the version and single entry point before admission.
// Only Agent may compile the graph or select the tools of individual steps.
func ReadFlowSource(raw json.RawMessage, manifest map[string]any, scope domain.Scope) (*FlowSource, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var spec struct {
		Source *FlowSource       `json:"source"`
		Nodes  []json.RawMessage `json:"nodes"`
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if !json.Valid(raw) || dec.Decode(&spec) != nil || len(spec.Nodes) < 1 || len(spec.Nodes) > 6 ||
		spec.Source == nil || scope.CanvasID == nil || spec.Source.CanvasID == uuid.Nil || spec.Source.CanvasID != *scope.CanvasID || spec.Source.Revision < 0 || spec.Source.CommitSeq < 0 {
		return nil, domain.ErrInvalid
	}
	for _, name := range []string{"workflow", "pipeline_id", "canvas_selection", "shot_field", "shot_production", "script_episode", "script_excerpt", "studio_context", "creative_brief_id", "approval_operation_id", "approval_batch_id", "requires_approval", "project_evidence", "domain_package", "skill_names", "builtin_skills"} {
		if _, ok := manifest[name]; ok {
			return nil, domain.ErrInvalid
		}
	}
	if ref, ok := manifest["canvas_references"]; ok {
		encoded, e := json.Marshal(ref)
		var pin struct {
			CanvasID  uuid.UUID `json:"canvas_id"`
			Revision  *int64    `json:"revision,string"`
			CommitSeq *int64    `json:"commit_seq,string"`
		}
		if e != nil || json.Unmarshal(encoded, &pin) != nil || pin.Revision == nil || pin.CommitSeq == nil || pin.CanvasID != spec.Source.CanvasID || *pin.Revision != spec.Source.Revision || *pin.CommitSeq != spec.Source.CommitSeq {
			return nil, domain.ErrInvalid
		}
	}
	return spec.Source, nil
}
