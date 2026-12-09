// Package contract contains the media purge contract shared with Canvas.
package contract

import (
	"errors"

	"github.com/google/uuid"
)

var (
	ErrAssetPurgeInUse = errors.New("canvas retains a reference to the asset")
	ErrAssetFenced     = errors.New("canvas asset is fenced for purge")
)

type AssetPurge struct {
	AssetID  uuid.UUID
	PurgeID  uuid.UUID
	Revision int64
}

type AssetPurgeState string

const (
	AssetPurgePrepared  AssetPurgeState = "prepared"
	AssetPurgeCancelled AssetPurgeState = "cancelled"
	AssetPurgeCompleted AssetPurgeState = "purged"
)
