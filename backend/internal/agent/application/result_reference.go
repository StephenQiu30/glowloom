package application

import (
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ImageReference identifies one approved output and its exact asset revision.
// Position is the creator's one-based position. Sequence is local to one task.
type ImageReference struct {
	SourceRunID  uuid.UUID `json:"source_run_id"`
	Position     int       `json:"position"`
	OperationID  uuid.UUID `json:"operation_id"`
	OutputID     uuid.UUID `json:"output_id"`
	Sequence     int32     `json:"sequence"`
	MediaAssetID uuid.UUID `json:"media_asset_id"`
	Revision     int64     `json:"revision"`
}

type confirmedOperation struct {
	OperationID   uuid.UUID `json:"operation_id"`
	ReservationID uuid.UUID `json:"reservation_id"`
}

// ApprovedOperationOrder follows the approval. Both the confirmation and request bindings
// must prove the exact same members, irrespective of database or receipt order.
func ApprovedOperationOrder(candidate, confirmation json.RawMessage, bound []uuid.UUID) []uuid.UUID {
	if len(bound) == 0 || len(bound) > domain.MaxProductionOperations {
		return nil
	}
	var proposal struct {
		OperationID uuid.UUID `json:"operation_id"`
		BatchID     uuid.UUID `json:"batch_id"`
		Items       []struct {
			OperationID uuid.UUID `json:"operation_id"`
		} `json:"items"`
	}
	var receipt struct {
		confirmedOperation
		BatchID uuid.UUID            `json:"batch_id"`
		Items   []confirmedOperation `json:"items"`
		Count   int                  `json:"confirmed_count"`
	}
	if json.Unmarshal(candidate, &proposal) != nil || json.Unmarshal(confirmation, &receipt) != nil ||
		proposal.BatchID != receipt.BatchID {
		return nil
	}
	if proposal.BatchID == uuid.Nil {
		if len(bound) != 1 || bound[0] == uuid.Nil || bound[0] != proposal.OperationID ||
			receipt.OperationID != bound[0] || receipt.ReservationID != bound[0] || len(proposal.Items) != 0 || len(receipt.Items) != 0 {
			return nil
		}
		return bound
	}
	if len(proposal.Items) != len(bound) || receipt.Count != len(bound) || len(receipt.Items) != len(bound) {
		return nil
	}
	confirmed := make(map[uuid.UUID]bool, len(bound))
	for _, id := range bound {
		confirmed[id] = false
	}
	for _, item := range receipt.Items {
		ok, exists := confirmed[item.OperationID]
		if !exists || ok || item.OperationID == uuid.Nil || item.OperationID != item.ReservationID {
			return nil
		}
		confirmed[item.OperationID] = true
	}
	ids := make([]uuid.UUID, 0, len(bound))
	for _, item := range proposal.Items {
		if !confirmed[item.OperationID] {
			return nil
		}
		delete(confirmed, item.OperationID)
		ids = append(ids, item.OperationID)
	}
	return ids
}

// OriginalImage uses the original sequence, never the index in a filtered list.
func OriginalImage(task operation.TaskDetail, position, sequence int) *ImageReference {
	if position < 1 || sequence < 0 || sequence >= int(task.OutputCount) {
		return nil
	}
	var ref *ImageReference
	for _, output := range task.Outputs {
		if int(output.Sequence) != sequence {
			continue
		}
		if ref != nil || output.Kind != "image" || output.ModerationStatus != "passed" ||
			output.ID == uuid.Nil || output.MediaAssetID == nil || *output.MediaAssetID == uuid.Nil {
			return nil
		}
		ref = &ImageReference{OperationID: task.ID, Position: position, Sequence: output.Sequence,
			OutputID: output.ID, MediaAssetID: *output.MediaAssetID}
	}
	return ref
}
