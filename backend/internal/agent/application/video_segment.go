package application

import (
	"bytes"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// VideoSegment locates the author's chosen interval [StartMS, EndMS) in an
// already authorized video. Episode is the original clip's display number.
type VideoSegment struct {
	AssetID  uuid.UUID `json:"asset_id"`
	Revision int64     `json:"revision"`
	Episode  int       `json:"episode"`
	StartMS  int64     `json:"start_ms"`
	EndMS    int64     `json:"end_ms"`
}

func (s VideoSegment) valid() bool {
	return s.AssetID != uuid.Nil && s.Revision > 0 && s.Revision <= 9007199254740991 && s.Episode > 0 && s.Episode <= 9007199254740991 && s.StartMS >= 0 && s.EndMS >= 3 && s.EndMS <= 300_000 && s.StartMS <= s.EndMS-3
}

// PinVideoSegment freezes the requested interval against the single project
// video resolved from the draft. Other production paths cannot share this run.
func PinVideoSegment(manifest map[string]any, pins MediaSelections, referenceImages int) (*VideoSegment, error) {
	studio, _ := manifest["studio_context"].(map[string]any)
	raw, selected := studio["source_segment"]
	if !selected {
		return nil, nil
	}
	if len(studio) != 1 || len(pins) != 1 || pins[0].MediaKind != "video" || referenceImages < 3 {
		return nil, domain.ErrInvalid
	}
	for _, key := range []string{"character_turnaround", "creative_brief_id", "shot_production", "workflow", "creation_flow", "canvas_selection", "canvas_references", "script_episode", "script_excerpt", "shot_field", "project_evidence", "domain_package", "skill_names", "approval_operation_id", "approval_batch_id", "pipeline_id"} {
		if _, mixed := manifest[key]; mixed {
			return nil, domain.ErrInvalid
		}
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return nil, domain.ErrInvalid
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var segment VideoSegment
	fields, _ := raw.(map[string]any)
	if len(fields) != 5 || fields["start_ms"] == nil || decoder.Decode(&segment) != nil || !segment.valid() {
		return nil, domain.ErrInvalid
	}
	revision, err := pins.Resolve(segment.AssetID, nil)
	if err != nil || revision != segment.Revision {
		return nil, domain.ErrConflict
	}
	return &segment, nil
}

// SelectedVideoSegment returns the immutable scope used by business tools.
func SelectedVideoSegment(raw json.RawMessage) (*VideoSegment, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var selected struct {
		Segment *VideoSegment `json:"source_segment"`
	}
	if json.Unmarshal(raw, &selected) != nil || selected.Segment != nil && !selected.Segment.valid() {
		return nil, domain.ErrInvalid
	}
	return selected.Segment, nil
}
