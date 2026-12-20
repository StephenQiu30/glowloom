package domain

// NodeOrigin is the initial inset for an empty scene. NodeBatchGap separates
// new batches from all existing cards in world coordinates.
const (
	NodeOrigin   = 80.0
	NodeBatchGap = 120.0
)

// DefaultNodeSize supplies the unscaled editor footprint for newly created nodes.
func DefaultNodeSize(kind string) (width, height float64) {
	switch kind {
	case NodeTypeGroup:
		return 760, 480
	case NodeTypeVideo, NodeTypeVideoGeneration:
		return 560, 315
	case NodeTypeTimeline:
		return 1200, 208
	case NodeTypeConfig, NodeTypeGeneration:
		return 624, 352
	case NodeTypeSubject:
		return 352, 352
	case NodeTypeCinemaStudio:
		return 400, 280
	case NodeTypeDirector:
		return 480, 320
	default:
		return 320, 320
	}
}

// Footprint measures an existing node without rewriting its saved geometry.
func (n Node) Footprint() (width, height float64) {
	if n.NodeType == NodeTypeTimeline && n.Width == nil && n.Height == nil {
		// Matches the editor's historical projection for older Yjs snapshots.
		return 640, 360
	}
	width, height = DefaultNodeSize(n.NodeType)
	if n.Width != nil && *n.Width > 0 {
		width = *n.Width
	}
	if n.Height != nil && *n.Height > 0 {
		height = *n.Height
	}
	return width, height
}

// MeasureNodes returns the outer corners of all occupied rectangles. Child
// coordinates are already absolute, even when their parent is collapsed.
func MeasureNodes(nodes []Node) (topLeft, bottomRight Coordinates) {
	for i, n := range nodes {
		w, h := n.Footprint()
		if i == 0 {
			topLeft = Coordinates{X: n.X, Y: n.Y}
			bottomRight = Coordinates{X: n.X + w, Y: n.Y + h}
			continue
		}
		topLeft.X, topLeft.Y = min(topLeft.X, n.X), min(topLeft.Y, n.Y)
		bottomRight.X, bottomRight.Y = max(bottomRight.X, n.X+w), max(bottomRight.Y, n.Y+h)
	}
	return topLeft, bottomRight
}

// PositionAfterNodes appends a new batch to the right of the creator's work.
func PositionAfterNodes(nodes []Node) (x, y float64) {
	if len(nodes) == 0 {
		return NodeOrigin, NodeOrigin
	}
	lo, hi := MeasureNodes(nodes)
	return hi.X + NodeBatchGap, lo.Y
}
