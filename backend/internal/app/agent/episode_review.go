package agent

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// Editing layout, selection or decoration does not revise the shot itself.
func episodeShotDigest(command uuid.UUID, n graph.Node) string {
	if n.NodeType != graph.NodeTypeText {
		return ""
	}
	if n.Config.Composer != nil {
		input, err := n.TextInput()
		if err != nil {
			return ""
		}
		return domain.ContentHash([]any{command, n.ID, input.Draft})
	}
	if n.Config.Text == nil {
		return ""
	}
	return domain.ContentHash([]any{command, n.ID, *n.Config.Text})
}

const episodeReviewRevision = "episodeReviewRevision"

// The editable canvas field is only a lookup hint. The owner's accepted
// command must bind this actor, source, asset and original observed revision.
func reviewCommand(video, command uuid.UUID, shot app.SceneTimelineShot, revision int64) uuid.UUID {
	binding := domain.ContentHash([]any{command, shot.NodeID, shot.ShotDigest, shot.AssetID, shot.Revision, revision})
	return uuid.NewSHA1(video, []byte("adopt-shot-v2:"+binding))
}

func reviewedTake(ctx context.Context, store productionCanvas, scope domain.Scope, original draftDelivery, video graph.Node, shot app.SceneTimelineShot) (bool, error) {
	if video.Config.Editor == nil || video.Config.Editor.Parameters == nil || shot.ShotDigest == "" || shot.AssetID == nil || shot.Revision < 1 {
		return false, nil
	}
	var observed string
	if json.Unmarshal(video.Config.Editor.Parameters.Values[episodeReviewRevision], &observed) != nil {
		return false, nil
	}
	revision, err := strconv.ParseInt(observed, 10, 64)
	if err != nil || revision < 1 {
		return false, nil
	}
	return store.HasAcceptedYjsCommand(ctx, scope.ActorID, original.CanvasID, original.CommandID, reviewCommand(video.ID, original.CommandID, shot, revision))
}

// A reviewed cut belongs to its ordered adopted media. Draft edits still
// invalidate the preview digest, but reconfirming the same bytes must find
// the author's existing trim, tracks and hand-written subtitles.
func episodeCutDigests(identity uuid.UUID, result app.SceneTimeline) (stable, legacy string) {
	inputs := result
	inputs.Digest = ""
	inputs.EpisodeTitle = ""
	inputs.Shots = slices.Clone(result.Shots)
	for i := range inputs.Shots {
		inputs.Shots[i].ShotDigest = ""
	}
	legacy = sceneDigest(identity, inputs)
	for i := range inputs.Shots {
		inputs.Shots[i].Prompt = ""
	}
	return "cut-v2:" + sceneDigest(identity, inputs), legacy
}

func sceneDigest(command uuid.UUID, inputs app.SceneTimeline) string {
	return domain.ContentHash(struct {
		Command uuid.UUID
		Inputs  app.SceneTimeline
	}{command, inputs})
}
