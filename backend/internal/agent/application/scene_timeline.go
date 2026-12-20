package application

import "github.com/google/uuid"

// SceneTimeline reports the inputs the author can currently assemble in receipt order.
type SceneTimeline struct {
	ProductBriefID *uuid.UUID          `json:"product_brief_id,omitempty"`
	ExportRevision int64               `json:"export_revision,omitempty"`
	EpisodeTitle   string              `json:"episode_title,omitempty"`
	CanvasID       uuid.UUID           `json:"canvas_id"`
	Shots          []SceneTimelineShot `json:"shots"`
	AspectRatio    string              `json:"aspect_ratio"`
	FPS            int                 `json:"fps"`
	Digest         string              `json:"digest,omitempty"`
	TimelineNodeID *uuid.UUID          `json:"timeline_node_id,omitempty"`
}

// SceneTimelineShot reports the current media binding for one ordered shot.
type SceneTimelineShot struct {
	ShotDigest string     `json:"shot_digest,omitempty"`
	Prompt     string     `json:"prompt,omitempty"`
	NodeID     uuid.UUID  `json:"node_id"`
	Title      string     `json:"title"`
	Status     string     `json:"status"`
	AssetID    *uuid.UUID `json:"asset_id,omitempty"`
	Revision   int64      `json:"revision,omitempty"`
	DurationMS int64      `json:"duration_ms,omitempty"`
	SHA256     string     `json:"sha256,omitempty"`
}
