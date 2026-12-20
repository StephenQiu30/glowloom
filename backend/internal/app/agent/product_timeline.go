package agent

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func productCutCommand(identity uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(identity, []byte("product-timeline"))
}

func productNodes(nodes []graph.Node) map[uuid.UUID]graph.Node {
	out := make(map[uuid.UUID]graph.Node, len(nodes))
	for _, node := range nodes {
		out[node.ID] = node
	}
	return out
}

// When replacing a reviewed take, relink only its original clip in the same
// Canvas command. A hand-replaced, deleted or locked clip is a conflict.
func relinkProductClip(ctx context.Context, store productionCanvas, scope domain.Scope, delivery draftDelivery, nodes []graph.Node, old *uuid.UUID, shot app.SceneTimelineShot) ([]graph.Operation, error) {
	cmd := productCutCommand(delivery.CommandID)
	exists, err := store.HasAcceptedYjsCommand(ctx, scope.ActorID, delivery.CanvasID, delivery.CommandID, cmd)
	if err != nil || !exists {
		return nil, err
	}
	timelineID := uuid.NewSHA1(cmd, []byte("timeline"))
	nodeIndex := slices.IndexFunc(nodes, func(n graph.Node) bool { return n.ID == timelineID })
	if nodeIndex < 0 || nodes[nodeIndex].Config.Timeline == nil {
		return nil, domain.ErrConflict
	}
	before := nodes[nodeIndex].Config.Timeline
	next := *before
	next.Clips = slices.Clone(before.Clips)
	id := uuid.NewSHA1(timelineID, shot.NodeID[:])
	ix := slices.IndexFunc(next.Clips, func(c graph.TimelineClip) bool { return c.ID == id })
	if ix < 0 {
		return nil, domain.ErrConflict
	}
	clip := &next.Clips[ix]
	if clip.Kind != "video" || clip.AssetID == nil || old == nil || *clip.AssetID != *old || shot.AssetID == nil {
		return nil, domain.ErrConflict
	}
	if *clip.AssetID == *shot.AssetID && clip.AssetSHA256 == shot.SHA256 {
		return nil, nil
	}
	if !slices.ContainsFunc(next.Tracks, func(track graph.TimelineTrack) bool {
		return track.ID == clip.TrackID && track.Visible && !track.Locked
	}) {
		return nil, domain.ErrConflict
	}
	clip.AssetID, clip.AssetSHA256 = shot.AssetID, shot.SHA256
	clip.SourceDurationMS = &shot.DurationMS
	if clip.SourceStartMS+clip.DurationMS > shot.DurationMS || next.Validate() != nil {
		return nil, domain.ErrConflict
	}
	op, err := productFieldChange(timelineID, "timeline", map[string]any{"timeline": before}, map[string]any{"timeline": next})
	if err != nil {
		return nil, err
	}
	return []graph.Operation{op}, nil
}
func productFieldChange(node uuid.UUID, field string, old, next any) (graph.Operation, error) {
	expected, err := json.Marshal(old)
	if err != nil {
		return graph.Operation{}, err
	}
	value, err := json.Marshal(next)
	if err != nil {
		return graph.Operation{}, err
	}
	yes := true
	return graph.Operation{Type: "set", NodeID: node, Path: []string{"config", field}, Expected: expected, ExpectedExists: &yes, Value: value}, nil
}
