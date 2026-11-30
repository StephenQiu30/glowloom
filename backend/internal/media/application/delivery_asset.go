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
	Location          *domain.ObjectLocation
	Content           ArtifactContent
	Kind              domain.Kind
	Revision          int64
	Ready             bool
	Reusable          bool
}

// GatewayDeliveryIdentity binds a formal output to the Media asset it archived.
type GatewayDeliveryIdentity struct {
	ProjectID, RequestID, AssetID uuid.UUID
	Kind                          domain.Kind
	SHA256                        string
}
