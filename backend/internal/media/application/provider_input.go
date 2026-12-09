package application

import (
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// ProviderInputAsset is an accepted original held by the caller's transaction.
type ProviderInputAsset struct {
	LocationID    uuid.UUID
	Object        domain.ObjectRef
	Kind          domain.Kind
	Revision      int64
	SHA256        string
	ByteSize      int64
	DurationMS    *int64
	Width, Height *int32
}
