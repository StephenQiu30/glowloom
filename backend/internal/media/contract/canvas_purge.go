// Package contract contains the media purge contract shared with Canvas.
package contract

import (
	"errors"

	"github.com/google/uuid"
)

var (
	// ErrAssetPurgeInUse indicates that Canvas still retains an asset reference.
	ErrAssetPurgeInUse = errors.New("canvas retains a reference to the asset")
	// ErrAssetFenced indicates that an asset cannot be referenced while removal is pending.
	ErrAssetFenced = errors.New("canvas asset is fenced for purge")
)

// AssetPurge identifies the exact asset revision and its removal operation.
type AssetPurge struct {
	AssetID  uuid.UUID
	PurgeID  uuid.UUID
	Revision int64
}

// AssetPurgeState records the Canvas owner’s outcome of a purge operation.
type AssetPurgeState string

const (
	// AssetPurgePrepared indicates that new Canvas references are fenced.
	AssetPurgePrepared AssetPurgeState = "prepared"
	// AssetPurgeCancelled indicates that the pending fence has been released.
	AssetPurgeCancelled AssetPurgeState = "cancelled"
	// AssetPurgeCompleted indicates that Media has removed the asset.
	AssetPurgeCompleted AssetPurgeState = "purged"
)
