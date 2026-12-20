package application

import "github.com/google/uuid"

// ShotVideoDraft identifies the editable video node created from an Agent shot.
type ShotVideoDraft struct {
	CanvasID     uuid.UUID `json:"canvas_id"`
	ShotID       uuid.UUID `json:"shot_id"`
	SourceNodeID uuid.UUID `json:"source_node_id"`
	VideoNodeID  uuid.UUID `json:"video_node_id"`
}

// ShotImageDraft preserves the source identities of an editable first frame.
type ShotImageDraft struct {
	CanvasID     uuid.UUID `json:"canvas_id"`
	ShotID       uuid.UUID `json:"shot_id"`
	SourceNodeID uuid.UUID `json:"source_node_id"`
	ImageNodeID  uuid.UUID `json:"image_node_id"`
}
