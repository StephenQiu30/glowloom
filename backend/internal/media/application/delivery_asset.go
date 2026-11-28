package application

import (
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// DeliveryAsset describes whether a project asset can serve as delivery
// evidence. Reusable also accepts historically skipped review when no consent
// is involved. Kind describes candidate metadata even when bytes are unavailable.
// SourceOperationID and Content identify the generated original.
type DeliveryAsset struct {
	SourceOperationID *uuid.UUID
	Content           ArtifactContent
	Kind              domain.Kind
	Ready             bool
	Reusable          bool
}
