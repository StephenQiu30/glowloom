package agent

import (
	"cmp"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

const (
	canvasGridColumns     = 3
	canvasMCPGroupPadding = 24.0
	canvasMCPGroupHeader  = 52.0
	canvasCardGap         = 60.0
	canvasMCPFlowLayerGap = 100.0
)

type canvasBox struct{ x, y, w, h float64 }

// Long text cards can grow beyond the standard footprint at creation time.
func newCardSize(kind, text string) (float64, float64) {
	w, h := graph.DefaultNodeSize(kind)
	if kind == graph.NodeTypeText {
		runes := utf8.RuneCountInString(strings.TrimSpace(text))
		lines := strings.Count(text, "\n") + 1
		h = min(560, max(h, float64(lines*24+runes+96)))
	}
	return w, h
}

func nodeBox(node graph.Node) canvasBox {
	w, h := node.Footprint()
	return canvasBox{x: node.X, y: node.Y, w: w, h: h}
}

func (a canvasBox) overlaps(b canvasBox) bool {
	return a.x < b.x+b.w && a.x+a.w > b.x && a.y < b.y+b.h && a.y+a.h > b.y
}

func computeDocumentBounds(nodes []graph.Node) canvasBounds {
	lo, hi := graph.MeasureNodes(nodes)
	return canvasBounds{MinX: lo.X, MinY: lo.Y, MaxX: hi.X, MaxY: hi.Y, Empty: len(nodes) == 0}
}

func canvasAnchor(nodes []graph.Node, placement string, width, height float64) (float64, float64) {
	if placement == "auto_below" && len(nodes) > 0 {
		lo, hi := graph.MeasureNodes(nodes)
		return lo.X, hi.Y + graph.NodeBatchGap
	}
	if placement == "origin" {
		start := canvasBox{x: graph.NodeOrigin, y: graph.NodeOrigin, w: width, h: height}
		return start.x, firstFreeRow(nodes, start)
	}
	return graph.PositionAfterNodes(nodes)
}

// Measure every column before moving the first node. A wider card in a later
// row then affects the whole column, including any nested group.
func arrangeGrid(cards []canvasBox, columns int) (float64, float64) {
	if len(cards) == 0 {
		return 0, 0
	}
	columns = min(columns, len(cards))
	widths := make([]float64, columns)
	for i, b := range cards {
		widths[i%columns] = max(widths[i%columns], b.w)
	}
	var x, y, rowH, width float64
	for i := range cards {
		col := i % columns
		if i > 0 && col == 0 {
			y += rowH + canvasCardGap
			x, rowH = 0, 0
		}
		cards[i].x, cards[i].y = x, y
		width = max(width, x+widths[col])
		rowH = max(rowH, cards[i].h)
		x += widths[col] + canvasCardGap
	}
	return width, y + rowH
}

// Sorting a private slice makes placement independent of document order.
// Stop at the first gap large enough; distant cards do not push results away.
func firstFreeRow(nodes []graph.Node, area canvasBox) float64 {
	occupied := make([]canvasBox, 0, len(nodes))
	for _, n := range nodes {
		b := nodeBox(n)
		if b.x < area.x+area.w+canvasCardGap && area.x < b.x+b.w+canvasCardGap && b.y+b.h+canvasCardGap > area.y {
			occupied = append(occupied, b)
		}
	}
	slices.SortFunc(occupied, func(a, b canvasBox) int { return cmp.Compare(a.y, b.y) })
	for _, other := range occupied {
		if area.y+area.h+canvasCardGap <= other.y {
			break
		}
		area.y = max(area.y, other.y+other.h+canvasCardGap)
	}
	return area.y
}

func belowSource(nodes []graph.Node, source graph.Node, width, height float64) (float64, float64) {
	base := nodeBox(source)
	return base.x, firstFreeRow(nodes, canvasBox{x: base.x, y: base.y + base.h + canvasCardGap, w: width, h: height})
}

// Existing groups are user-owned. Fit new children inside their current bounds
// without resizing the container, rearranging its members or editing its ancestors.
func groupSlot(parent graph.Node, byID map[uuid.UUID]graph.Node, width, height float64) (float64, float64, bool) {
	box := nodeBox(parent)
	left, top := box.x+canvasMCPGroupPadding, box.y+canvasMCPGroupHeader
	right, bottom := box.x+box.w-canvasMCPGroupPadding, box.y+box.h-canvasMCPGroupPadding
	if left+width > right || top+height > bottom {
		return 0, 0, false
	}
	ancestors := map[uuid.UUID]bool{parent.ID: true}
	for parent.ParentID != nil && !ancestors[*parent.ParentID] {
		ancestors[*parent.ParentID] = true
		parent = byID[*parent.ParentID]
	}
	// Scan horizontal shelves from top to bottom. Jump to the next obstacle's
	// bottom when a shelf is full instead of probing each pixel.
	var occupied []canvasBox
	for id, node := range byID {
		if !ancestors[id] {
			b := nodeBox(node)
			if box.overlaps(b) {
				occupied = append(occupied, b)
			}
		}
	}
	slices.SortFunc(occupied, func(a, b canvasBox) int { return cmp.Compare(a.x, b.x) })
	for y := top; y+height <= bottom; {
		x, next := left, math.Inf(1)
		for _, b := range occupied {
			if y >= b.y+b.h+canvasCardGap || y+height+canvasCardGap <= b.y || x >= b.x+b.w+canvasCardGap {
				continue
			}
			if x+width+canvasCardGap <= b.x {
				break
			}
			x = b.x + b.w + canvasCardGap
			next = min(next, b.y+b.h+canvasCardGap)
		}
		if x+width <= right {
			return x, y, true
		}
		y = next
	}
	return 0, 0, false
}

// Group child links influence the enclosing groups' order. The links themselves
// always keep their original endpoints. Unlinked batches follow declaration order.
func flowLayers(members []int, parents map[int]int, edges []resolvedCanvasEdge) [][]int {
	index := make(map[int]int, len(members))
	for i, m := range members {
		index[m] = i
	}
	sibling := func(m int) int {
		for m >= 0 {
			if idx, ok := index[m]; ok {
				return idx
			}
			m = parents[m]
		}
		return -1
	}
	outgoing := make([][]int, len(members))
	degree := make([]int, len(members))
	linked := false
	for _, e := range edges {
		from, to := sibling(e.fromIx), sibling(e.toIx)
		if from < 0 || to < 0 || from == to {
			continue
		}
		outgoing[from] = append(outgoing[from], to)
		degree[to]++
		linked = true
	}
	// Order parallel branches by the mean position of their immediate
	// predecessors. Stable ties retain the Agent's declared order.
	rank := make([]float64, len(members))
	count := make([]int, len(members))
	var layers [][]int
	for remaining := len(members); remaining > 0; {
		var layer []int
		for i, d := range degree {
			if d == 0 {
				layer = append(layer, i)
				if !linked {
					break
				}
			}
		}
		if len(layer) == 0 {
			// Cycles are legal for annotation edges. Keep the input order stable.
			layer = []int{slices.IndexFunc(degree, func(d int) bool { return d > 0 })}
		}
		if len(layers) > 0 {
			slices.SortStableFunc(layer, func(a, b int) int { return cmp.Compare(rank[a], rank[b]) })
		}
		for pos, i := range layer {
			degree[i] = -1
			for _, to := range outgoing[i] {
				if degree[to] > 0 {
					degree[to]--
					count[to]++
					rank[to] += (float64(pos) - rank[to]) / float64(count[to])
				}
			}
		}
		layers = append(layers, layer)
		remaining -= len(layer)
	}
	return layers
}

func arrangeFlow(cards []canvasBox, layers [][]int, horizontal bool) (float64, float64) {
	var width, height, offset float64
	for _, layer := range layers {
		across := 0.0
		for _, index := range layer {
			b := &cards[index]
			if horizontal {
				b.x, b.y = offset, across
				across += b.h + canvasCardGap
			} else {
				b.x, b.y = across, offset
				across += b.w + canvasCardGap
			}
			width = max(width, b.x+b.w)
			height = max(height, b.y+b.h)
		}
		if horizontal {
			offset = width + canvasMCPFlowLayerGap
		} else {
			offset = height + canvasMCPFlowLayerGap
		}
	}
	// Center shorter layers across the flow so forks and joins fan out evenly.
	for _, layer := range layers {
		last := cards[layer[len(layer)-1]]
		for _, index := range layer {
			if horizontal {
				cards[index].y += (height - last.y - last.h) / 2
			} else {
				cards[index].x += (width - last.x - last.w) / 2
			}
		}
	}
	return width, height
}
