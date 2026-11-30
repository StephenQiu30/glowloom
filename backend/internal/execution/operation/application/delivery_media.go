package application

import (
	"context"

	"github.com/google/uuid"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// DeliveryMedia supplies media-owned delivery facts in the authorized project.
type DeliveryMedia interface {
	ReadDeliveryAssets(context.Context, uuid.UUID, []uuid.UUID) (map[uuid.UUID]media.DeliveryAsset, error)
	LockDeliveryAssets(context.Context, uuid.UUID, []uuid.UUID) (map[uuid.UUID]media.DeliveryAsset, error)
}
