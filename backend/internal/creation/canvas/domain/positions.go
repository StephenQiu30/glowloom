package domain

import (
	"encoding/json"

	"github.com/google/uuid"
)

// PositionChange is the runtime-observed replacement of an entire placement.
// Parent changes and other fields never use this admission path.
type PositionChange struct {
	ID     uuid.UUID   `json:"id"`
	Before Coordinates `json:"before"`
	After  Coordinates `json:"after"`
}

// Coordinates are the absolute coordinates of a root node on the canvas.
type Coordinates struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// ValidLayout checks the scalar invariants that ValidateGraph leaves to the
// operation evaluator. A sparse chain must start from a fully valid document.
func ValidLayout(doc Document) bool {
	for _, n := range doc.Nodes {
		if !validTitle(n.Title) || !coordinate(n.X) || !coordinate(n.Y) || !dimension(n.NodeType, n.Width) || !dimension(n.NodeType, n.Height) || !validZIndex(n.ZIndex) {
			return false
		}
	}
	return true
}

// ApplyPositions runs the existing field policy on just the locked rows.
// All relationships, parent assignments, input and media fields are immutable
// for this operation. Full graph validation was performed at the anchor.
func ApplyPositions(doc Document, moves []PositionChange) ([]Operation, OperationOutcome, error) {
	if len(moves) == 0 || len(moves) > 32 || len(moves) != len(doc.Nodes) {
		return nil, OperationOutcome{}, ErrInvalidCommand
	}
	nodes := make(map[uuid.UUID]Node, len(doc.Nodes))
	for _, n := range doc.Nodes {
		nodes[n.ID] = n
	}
	ops := make([]Operation, 0, len(moves))
	for _, m := range moves {
		n, ok := nodes[m.ID]
		if !ok || m.ID == uuid.Nil || n.ParentID != nil || n.X != m.Before.X || n.Y != m.Before.Y || m.Before == m.After || !coordinate(m.After.X) || !coordinate(m.After.Y) {
			return nil, OperationOutcome{}, ErrInvalidCommand
		}
		delete(nodes, m.ID)
		value, err := json.Marshal(m.After)
		if err != nil {
			return nil, OperationOutcome{}, err
		}
		ops = append(ops, Operation{Type: "set", NodeID: m.ID, Path: []string{"position"}, Value: value})
	}
	out, err := applyOperations(doc, ops, false)
	if err != nil {
		return nil, OperationOutcome{}, err
	}
	return ops, out, nil
}
