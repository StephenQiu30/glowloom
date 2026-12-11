package event

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
)

// ProjectProvisioningHandler consumes project provisioning outbox messages.
type ProjectProvisioningHandler struct {
	worker *application.ProjectProvisioningWorker
}

// NewProjectProvisioningHandler binds the event adapter to the provisioning worker.
func NewProjectProvisioningHandler(worker *application.ProjectProvisioningWorker) *ProjectProvisioningHandler {
	return &ProjectProvisioningHandler{worker: worker}
}

// Handle passes the original provisioning operation to the worker.
func (h *ProjectProvisioningHandler) Handle(ctx context.Context, record inbox.Record) error {
	var event struct {
		ID      uuid.UUID `json:"event_id"`
		Type    string    `json:"event_type"`
		Project uuid.UUID `json:"project_id"`
		Data    struct {
			Operation uuid.UUID `json:"operation_id"`
		} `json:"data"`
	}
	if record.Topic != application.ProjectCanvasProvisionTopic || json.Unmarshal(record.Value, &event) != nil ||
		event.Type != record.Topic || event.ID == uuid.Nil || event.ID != event.Data.Operation ||
		event.Project == uuid.Nil || event.Project.String() != string(record.Key) {
		return fmt.Errorf("invalid Canvas project-provisioning event")
	}
	return h.worker.Execute(ctx, event.Data.Operation)
}
