package application

import "github.com/google/uuid"

// ProjectNavigation is workspace-owned identity and presentation, not a graph revision.
type ProjectNavigation struct {
	MainCanvasID    uuid.UUID
	Name, OwnerName string
	Archived        bool
}
