package application

import "github.com/google/uuid"

// ProductTakeChoice targets a reviewed shot within its original delivery run.
type ProductTakeChoice struct {
	ShotDigest       string     `json:"shot_digest" binding:"required"`
	NodeID           uuid.UUID  `json:"node_id" binding:"required"`
	AssetID          uuid.UUID  `json:"asset_id" binding:"required"`
	Revision         int64      `json:"revision" binding:"required"`
	PreviousAssetID  *uuid.UUID `json:"previous_asset_id,omitempty"`
	PreviousRevision int64      `json:"previous_revision,omitempty"`
}

// PackagingChoice selects an authorized packaging image for the middle shot.
type PackagingChoice struct {
	NodeID          uuid.UUID `json:"node_id" binding:"required"`
	ShotDigest      string    `json:"shot_digest" binding:"required"`
	PreviousBriefID uuid.UUID `json:"previous_brief_id" binding:"required"`
	BriefID         uuid.UUID `json:"brief_id" binding:"required"`
}
