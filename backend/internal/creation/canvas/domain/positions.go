package domain

import (
	"encoding/json"

	"github.com/google/uuid"
)

// LayoutChange records both sides of one complete field replacement. A
// transaction can replace placements or fixed media sizes, never both.
type LayoutChange[T Coordinates | Dimensions] struct {
	ID     uuid.UUID `json:"id"`
	Before T         `json:"before"`
	After  T         `json:"after"`
}

// PositionChange replaces a root node's placement without changing its parent.
type PositionChange = LayoutChange[Coordinates]

// SizeChange replaces only an existing media rectangle's dimensions.
type SizeChange = LayoutChange[Dimensions]

// MaxPositionChanges bounds a placement batch. MaxMediaSizeChanges allows
// media fits up to the existing command limit, subject to the same byte cap.
const (
	MaxPositionChanges  = 32
	MaxMediaSizeChanges = 100
)

// Coordinates are the absolute coordinates of a root node on the canvas.
type Coordinates struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Dimensions are the two required components of a size assignment.
type Dimensions struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// FixedMedia restricts sparse fitting to root media resources with a stable
// binding. Drafts, editable metadata and generated results use full admission.
func FixedMedia(n Node) bool {
	return (n.NodeType == NodeTypeImage || n.NodeType == NodeTypeVideo) &&
		n.NodeAction == NodeActionResource && n.ParentID == nil && n.LastOperationID == nil &&
		n.RefType == RefTypeMediaAsset && n.RefID != nil && *n.RefID != uuid.Nil &&
		n.Config.Editor == nil && n.Config.Draft == nil && n.Width != nil && n.Height != nil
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
	return applyLayout(doc, moves, MaxPositionChanges, "position", func(n Node, m PositionChange) bool {
		return n.X == m.Before.X && n.Y == m.Before.Y && coordinate(m.After.X) && coordinate(m.After.Y)
	})
}

// ApplyMediaSizes uses the normal set-size evaluator. Only complete,
// non-growing replacements can reuse the validated projection and its budget.
func ApplyMediaSizes(doc Document, sizes []SizeChange) ([]Operation, OperationOutcome, error) {
	return applyLayout(doc, sizes, MaxMediaSizeChanges, "size", func(n Node, m SizeChange) bool {
		return FixedMedia(n) && *n.Width == m.Before.Width && *n.Height == m.Before.Height &&
			m.After.Width <= m.Before.Width && m.After.Height <= m.Before.Height &&
			dimension(n.NodeType, &m.After.Width) && dimension(n.NodeType, &m.After.Height)
	})
}

func applyLayout[T Coordinates | Dimensions](doc Document, moves []LayoutChange[T], limit int, field string, valid func(Node, LayoutChange[T]) bool) ([]Operation, OperationOutcome, error) {
	if len(moves) == 0 || len(moves) > limit || len(moves) != len(doc.Nodes) {
		return nil, OperationOutcome{}, ErrInvalidCommand
	}
	nodes := make(map[uuid.UUID]Node, len(doc.Nodes))
	for _, n := range doc.Nodes {
		nodes[n.ID] = n
	}
	ops := make([]Operation, 0, len(moves))
	for _, m := range moves {
		n, ok := nodes[m.ID]
		if !ok || m.ID == uuid.Nil || n.ParentID != nil || m.Before == m.After || !valid(n, m) {
			return nil, OperationOutcome{}, ErrInvalidCommand
		}
		delete(nodes, m.ID)
		value, err := json.Marshal(m.After)
		if err != nil {
			return nil, OperationOutcome{}, err
		}
		ops = append(ops, Operation{Type: "set", NodeID: m.ID, Path: []string{field}, Value: value})
	}
	out, err := applyOperations(doc, ops, false)
	if err != nil {
		return nil, OperationOutcome{}, err
	}
	return ops, out, nil
}
