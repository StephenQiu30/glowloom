package agent

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// AdoptEpisodeTake connects an existing project video to one reviewed storyboard shot.
// Its CAS fences both the asset the author saw and the canvas edit itself.
func (b *Boundary) AdoptEpisodeTake(ctx context.Context, scope domain.Scope, id uuid.UUID, in app.EpisodeTakeChoice) (app.SceneTimelineShot, error) {
	var empty app.SceneTimelineShot
	if in.AssetID == uuid.Nil || in.NodeID == uuid.Nil || in.CommandID == uuid.Nil || in.Revision < 1 {
		return empty, domain.ErrInvalid
	}
	production, err := b.EpisodeProduction(ctx, scope, id, nil)
	if err != nil {
		return empty, err
	}
	if in.Continuity == "" || in.Continuity != production.Continuity {
		return empty, domain.ErrConflict
	}
	scope.CanvasID = &production.CanvasID
	var original draftDelivery
	for _, scene := range production.Scenes {
		for _, delivery := range scene.Deliveries {
			if delivery.CommandID != in.CommandID {
				continue
			}
			a := domain.Authority{Admission: domain.Admission{Scope: scope, RootRunID: delivery.RunID}}
			original, err = b.reviewedDelivery(ctx, scope, scene, delivery)
			if err != nil {
				return empty, err
			}
			if original.Source == nil || !sameScene(*original.Source, scene.Source) || !slices.ContainsFunc(original.Nodes, func(n draftNodeReceipt) bool { return n.NodeID == in.NodeID }) {
				return empty, domain.ErrNotFound
			}
			if delivery.RunID == uuid.Nil {
				raw, e := json.Marshal(original.Source)
				if e != nil {
					return empty, e
				}
				_, err = b.prepareDeliveredVideo(ctx, scope, in.NodeID, shotOrigin{CommandID: original.CommandID, Source: raw})
			} else {
				_, err = b.PrepareShotVideo(ctx, a, in.NodeID)
			}
			if err != nil {
				return empty, err
			}
		}
	}
	if original.CommandID == uuid.Nil {
		return empty, domain.ErrNotFound
	}
	_, videoID := shotVideoIDs(in.NodeID)
	store := canvasStore(b.db)
	actor := app.Principal(scope)
	state, err := store.LoadYjs(ctx, actor, production.CanvasID)
	if err != nil {
		return empty, businessError(err)
	}
	if !state.Document.Permissions.Write || state.Document.ProjectID != scope.ProjectID {
		return empty, domain.ErrNotFound
	}
	ix := slices.IndexFunc(state.CommandDocument.Nodes, func(n graph.Node) bool { return n.ID == videoID })
	if ix < 0 {
		return empty, domain.ErrNotFound
	}
	video := state.CommandDocument.Nodes[ix]
	if video.Config.Editor == nil || video.Config.Editor.Parameters == nil {
		return empty, domain.ErrConflict
	}
	current := video.RefID
	priorVersion := int64(0)
	for _, f := range video.Config.Editor.Files {
		if f.Purpose == "CONTENT" && current != nil && f.FileID == *current {
			priorVersion, _ = strconv.ParseInt(f.Version, 10, 64)
		}
	}
	shot := app.SceneTimelineShot{NodeID: in.NodeID, Title: video.Title, AssetID: &in.AssetID, Revision: in.Revision}
	check := func(db *gorm.DB, lock bool) (app.SceneTimelineShot, error) {
		facts, e := sceneInputs(ctx, db, scope, original, []app.SceneTimelineShot{shot}, lock)
		if e != nil {
			return empty, e
		}
		if facts.Digest == "" {
			return empty, domain.ErrConflict
		}
		return facts.Shots[0], nil
	}
	if current != nil && *current == in.AssetID && priorVersion == in.Revision {
		return check(b.db, false)
	}
	if !sameStructure(current, in.PreviousAssetID) || priorVersion != in.PreviousRevision {
		return empty, domain.ErrConflict
	}
	valid, err := check(b.db, false)
	if err != nil {
		return empty, err
	}
	editor := *video.Config.Editor
	params := *editor.Parameters
	params.Mode = "MANUAL"
	editor.Parameters = &params
	editor.Files = slices.DeleteFunc(slices.Clone(editor.Files), func(f graph.EditorFileReference) bool { return f.Purpose == "CONTENT" })
	editor.Files = append(editor.Files, graph.EditorFileReference{Purpose: "CONTENT", FileID: in.AssetID, Version: strconv.FormatInt(in.Revision, 10), ReferenceKey: "file-" + in.AssetID.String()})
	val, err := json.Marshal(editor)
	if err != nil {
		return empty, err
	}
	old, err := json.Marshal(video.Config.Editor)
	if err != nil {
		return empty, err
	}
	exists := true
	ops := []graph.Operation{{Type: "set", NodeID: videoID, Path: []string{"config", "editor"}, Value: val, Expected: old, ExpectedExists: &exists}}
	if current == nil || *current != in.AssetID {
		before := graph.MediaRef{Empty: true}
		if current != nil {
			before = graph.MediaRef{AssetID: *current}
		}
		ops = append(ops, graph.Operation{Type: "replace_media", NodeID: videoID, ExpectedMediaRef: &before, NewMediaRef: &graph.MediaRef{AssetID: in.AssetID}})
	}
	command := uuid.NewSHA1(videoID, []byte("adopt:"+domain.ContentHash(in)+":"+strconv.FormatInt(state.CommandDocument.Revision, 10)))
	prepared, err := canvas.NewYjsService(store, b.canvasRuntime).PrepareCommands(ctx, actor, production.CanvasID, canvas.YjsCommandInput{CommandID: command, SessionID: original.CommandID, ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq, Operations: ops})
	if err != nil {
		return empty, businessError(err)
	}
	err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, e := episodeDefinitions(ctx, tx, scope, *original.Source, true); e != nil {
			return e
		}
		if _, e := check(tx, true); e != nil {
			return e
		}
		result, e := canvas.NewYjsService(canvasStore(tx), b.canvasRuntime).CommitCommands(ctx, actor, prepared)
		if e != nil {
			return e
		}
		if result.Status != canvas.YjsReceiptStatusAccepted {
			return domain.ErrConflict
		}
		return nil
	})
	if err != nil {
		return empty, businessError(err)
	}
	if b.canvasNotify != nil {
		b.canvasNotify(production.CanvasID)
	}
	return valid, nil
}
