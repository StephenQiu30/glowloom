package application

import "github.com/google/uuid"

// EpisodeSource points to one authorized range of an immutable source.
type EpisodeSource struct {
	VersionID   uuid.UUID  `json:"version_id"`
	LineageID   uuid.UUID  `json:"lineage_id"`
	SourceID    uuid.UUID  `json:"source_id"`
	Start       int        `json:"start"`
	End         int        `json:"end"`
	EpisodeID   *uuid.UUID `json:"episode_id,omitempty"`
	VersionSpan bool       `json:"version_span,omitempty"`
	Continuity  string     `json:"continuity,omitempty"`
}

// EpisodeReference freezes a project Bible identity and its confirmed version.
type EpisodeReference struct {
	ImageID       *uuid.UUID `json:"image_id,omitempty"`
	ImageRevision int64      `json:"image_revision,omitempty"`
	Kind          string     `json:"kind"`
	EntryID       uuid.UUID  `json:"entry_id"`
	VersionID     uuid.UUID  `json:"version_id"`
}
type EpisodeDefinition struct {
	ImageSHA256 string `json:"image_sha256,omitempty"`
	EpisodeReference
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}
type EpisodeScene struct {
	Title      string            `json:"title"`
	Source     EpisodeSource     `json:"source"`
	Deliveries []EpisodeDelivery `json:"deliveries,omitempty"`
}
type EpisodeDelivery struct {
	CommandID uuid.UUID `json:"command_id"`
	SessionID uuid.UUID `json:"session_id"`
	RunID     uuid.UUID `json:"run_id"`
}
type EpisodeProduction struct {
	NeedsReview bool                `json:"needs_review,omitempty"`
	EpisodeID   uuid.UUID           `json:"episode_id"`
	CanvasID    uuid.UUID           `json:"canvas_id"`
	Title       string              `json:"title"`
	Revision    int64               `json:"revision"`
	Continuity  string              `json:"continuity,omitempty"`
	Definitions []EpisodeDefinition `json:"definitions"`
	Scenes      []EpisodeScene      `json:"scenes"`
}
type EpisodeSettings struct {
	ExpectedRevision int64              `json:"expected_revision"`
	References       []EpisodeReference `json:"references"`
}
type EpisodeAssembly struct {
	Continuity string      `json:"continuity" binding:"required"`
	Commands   []uuid.UUID `json:"commands" binding:"required"`
	Digest     string      `json:"digest,omitempty"`
}

type EpisodeTakeChoice struct {
	Continuity       string     `json:"continuity" binding:"required"`
	CommandID        uuid.UUID  `json:"command_id" binding:"required"`
	NodeID           uuid.UUID  `json:"node_id" binding:"required"`
	AssetID          uuid.UUID  `json:"asset_id" binding:"required"`
	Revision         int64      `json:"revision" binding:"required"`
	PreviousAssetID  *uuid.UUID `json:"previous_asset_id,omitempty"`
	PreviousRevision int64      `json:"previous_revision,omitempty"`
}
