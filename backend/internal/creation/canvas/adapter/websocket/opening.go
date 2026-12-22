package websocket

import (
	"encoding/json"
	"math"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// A small, read-authorized view of the exact snapshot following this message.
// It is never installed as a document baseline or broadcast to other users.
type sceneOpening struct {
	Epoch     uuid.UUID               `json:"epoch"`
	CommitSeq application.Revision    `json:"commitSeq"`
	GraphHash string                  `json:"graphHash"`
	Count     int                     `json:"count"`
	Movable   bool                    `json:"movable"`
	Document  application.DocumentDTO `json:"document"`
}

func openingFor(state application.YjsState, body json.RawMessage) *sceneOpening {
	doc := state.Document
	// A viewport is a one-shot spatial hint, not a camera change. A missing,
	// oversized or unrepresentable view falls back to the ordinary snapshot.
	var request struct {
		Viewport struct {
			X      float64 `json:"x"`
			Y      float64 `json:"y"`
			Width  float64 `json:"width"`
			Height float64 `json:"height"`
			Saved  bool    `json:"saved"`
		} `json:"viewport"`
	}
	if !doc.Permissions.Read || len(doc.Nodes) <= 64 || len(body) > 512 || json.Unmarshal(body, &request) != nil {
		return nil
	}
	v := request.Viewport
	if v.Width <= 0 || v.Height <= 0 || v.Width > 100000 || v.Height > 100000 || math.Abs(v.X) > 1e8 || math.Abs(v.Y) > 1e8 {
		return nil
	}
	const limit = 64
	visible := make(map[uuid.UUID]bool, limit)
	movable := doc.Permissions.Write && doc.ReadOnlyReason == nil
	minX, maxX, minY, maxY := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
	for i := range doc.Nodes {
		n := &doc.Nodes[i]
		w, h := 640.0, 640.0
		if n.Width != nil {
			w = *n.Width
		}
		if n.Height != nil {
			h = *n.Height
		}
		minX, maxX = math.Min(n.X, minX), math.Max(n.X+w, maxX)
		minY, maxY = math.Min(n.Y, minY), math.Max(n.Y+h, maxY)
		if n.ParentID != nil || n.NodeType == "group" {
			movable = false
		}
		if n.X+w >= v.X-96 && n.X <= v.X+v.Width+96 && n.Y+h >= v.Y-96 && n.Y <= v.Y+v.Height+96 {
			visible[n.ID] = true
			if len(visible) > limit {
				return nil
			}
		}
	}
	// Preserve the normal fit-to-selection/fit-to-document behavior when a
	// fresh canvas is compact enough to be viewed in its entirety.
	if len(visible) == 0 || (!v.Saved && maxX-minX < 3*v.Width && maxY-minY < 3*v.Height) {
		return nil
	}
	if !movable {
		// Preserve the complete containment tree or omit the preview.
		for {
			before := len(visible)
			for i := range doc.Nodes {
				n := &doc.Nodes[i]
				if n.ParentID != nil && (visible[n.ID] || visible[*n.ParentID]) {
					visible[n.ID], visible[*n.ParentID] = true, true
					if len(visible) > limit {
						return nil
					}
				}
			}
			if len(visible) == before {
				break
			}
		}
	}
	doc.Nodes = make([]application.NodeDTO, 0, len(visible))
	for i := range state.Document.Nodes {
		n := &state.Document.Nodes[i]
		if visible[n.ID] {
			doc.Nodes = append(doc.Nodes, *n)
		}
	}
	doc.Edges = make([]domain.Edge, 0)
	for _, e := range state.Document.Edges {
		if visible[e.SourceNodeID] && visible[e.TargetNodeID] {
			if len(doc.Edges) >= 128 {
				return nil
			}
			doc.Edges = append(doc.Edges, e)
		}
	}
	result := &sceneOpening{Epoch: state.Epoch, CommitSeq: state.CommitSeq, GraphHash: state.GraphHash, Count: len(state.Document.Nodes), Movable: movable, Document: doc}
	if b, err := json.Marshal(result); err != nil || len(b) > 48<<10 {
		return nil
	}
	return result
}
