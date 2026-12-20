package application

import (
	"bytes"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// ShotProduction is the creator's ordered subset of delivered draft cards.
// This pin limits a new quote. It never authorizes dispatch or adoption.
type ShotProduction struct {
	CanvasID  uuid.UUID   `json:"canvas_id"`
	Revision  int64       `json:"revision,string"`
	CommitSeq int64       `json:"commit_seq,string"`
	NodeIDs   []uuid.UUID `json:"node_ids"`
}

// ReadShotProduction validates both incoming pins and the immutable run copy.
func ReadShotProduction(raw json.RawMessage, scope domain.Scope) (*ShotProduction, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var pin ShotProduction
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if !json.Valid(raw) || dec.Decode(&pin) != nil || scope.CanvasID == nil || pin.CanvasID == uuid.Nil || *scope.CanvasID != pin.CanvasID ||
		pin.Revision < 1 || pin.CommitSeq < 1 || len(pin.NodeIDs) < 2 || len(pin.NodeIDs) > 20 {
		return nil, domain.ErrInvalid
	}
	seen := make(map[uuid.UUID]bool, len(pin.NodeIDs))
	for _, id := range pin.NodeIDs {
		if id == uuid.Nil || seen[id] {
			return nil, domain.ErrInvalid
		}
		seen[id] = true
	}
	return &pin, nil
}
