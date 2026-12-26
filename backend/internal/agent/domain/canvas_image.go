package domain

import "github.com/google/uuid"

// CanvasImageTarget is a read-only binding, not permission to execute a job.
// The source text, media credentials, and price stay with their owners.
type CanvasImageTarget struct {
	CanvasID     uuid.UUID `json:"canvasId"`
	PromptNodeID uuid.UUID `json:"promptNodeId"`
	NodeID       uuid.UUID `json:"nodeId"`
	Revision     int64     `json:"revision,string"`
	CommitSeq    int64     `json:"commitSeq,string"`
	ReceiptID    uuid.UUID `json:"receiptId"`
}
