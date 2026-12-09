package application

import (
	"time"

	"github.com/google/uuid"
)

// CanvasCharge is one immutable user charge, never a reservation or provider overage.
type CanvasCharge struct {
	ID           uuid.UUID `json:"id"`
	OperationID  uuid.UUID `json:"operation_id"`
	AmountMicros string    `json:"amount_micros"`
	CreatedAt    time.Time `json:"created_at"`
	ModelKey     string    `json:"model_key"`
}

// CanvasUsage contains exact amounts and a bounded page of settled ledger facts.
type CanvasUsage struct {
	Currency      string         `json:"currency" enums:"CNY"`
	SettledMicros string         `json:"settled_micros"`
	TaskCount     string         `json:"task_count"`
	Entries       []CanvasCharge `json:"entries"`
	NextPage      *int           `json:"next_page"`
}

// CanvasInformation exposes authoritative metadata separately from the live graph.
type CanvasInformation struct {
	ID        uuid.UUID   `json:"id"`
	ProjectID uuid.UUID   `json:"project_id"`
	Revision  Revision    `json:"revision" swaggertype:"string"`
	OwnerName string      `json:"owner_name"`
	CreatedAt time.Time   `json:"created_at"`
	UpdatedAt time.Time   `json:"updated_at"`
	Usage     CanvasUsage `json:"usage"`
}
