package application

import "github.com/google/uuid"

// DeliveryAsset describes whether a project asset can serve as delivery
// evidence. Reusable also accepts historically skipped review when no consent
// is involved. SourceOperationID and Content identify the generated original.
type DeliveryAsset struct {
	SourceOperationID *uuid.UUID
	Content           ArtifactContent
	Ready             bool
	Reusable          bool
}
