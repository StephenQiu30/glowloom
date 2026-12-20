package agent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func (b *Boundary) sceneDelivery(ctx context.Context, a domain.Authority, id, command uuid.UUID) (draftDelivery, error) {
	var delivery draftDelivery
	raw, err := agentpg.ReadSceneDraftReceipt(ctx, b.db, a.RootRunID, id, command)
	if err != nil {
		return delivery, err
	}
	if err = json.Unmarshal(raw, &delivery); err != nil {
		return delivery, err
	}
	if delivery.CanvasID != id || (delivery.Source == nil) == (delivery.BriefID == nil) || delivery.CommandID == uuid.Nil || len(delivery.Nodes) != 3 {
		return delivery, domain.ErrNotFound
	}
	for i, node := range delivery.Nodes {
		if node.Position != i || node.Kind != "shot" || node.NodeID != draftNodeID(delivery.CommandID, i) || (node.ShotID != nil && *node.ShotID != draftShotID(node.NodeID)) {
			return delivery, domain.ErrNotFound
		}
	}
	return delivery, nil
}

// SceneTimeline resolves only the three shots issued by this run. A nonempty
// digest is the author's decision to assemble the inputs returned by preview.
func (b *Boundary) SceneTimeline(ctx context.Context, a domain.Authority, digest string) (app.SceneTimeline, error) {
	var result app.SceneTimeline
	if a.Scope.CanvasID == nil {
		return result, domain.ErrNotFound
	}
	target, err := b.canvasTargetScope(ctx, b.db, a.Scope)
	if err != nil {
		return result, err
	}
	id := *target.CanvasID
	original, err := b.sceneDelivery(ctx, a, id, uuid.Nil)
	if err != nil {
		return result, err
	}
	resolve := func(db *gorm.DB, nodes map[uuid.UUID]graph.Node, lock bool) (app.SceneTimeline, error) {
		shots, err := sceneShotBindings(ctx, b.production(db), target, original, nodes)
		if err != nil {
			return app.SceneTimeline{}, err
		}
		out, err := sceneInputs(ctx, db, target, original, shots, lock)
		if err != nil || original.BriefID == nil {
			return out, err
		}
		current, err := verifyPackaging(ctx, db, target, original, nodes, lock)
		if err != nil {
			return app.SceneTimeline{}, err
		}
		out.ProductBriefID = &current.ID
		return out, nil
	}
	return b.assembleTimeline(ctx, target, original.CommandID, digest, resolve)
}

// assembleTimeline commits the exact reviewed media under a canvas CAS and reopens existing edits.
func (b *Boundary) assembleTimeline(ctx context.Context, target domain.Scope, identity uuid.UUID, digest string, resolve func(*gorm.DB, map[uuid.UUID]graph.Node, bool) (app.SceneTimeline, error)) (app.SceneTimeline, error) {
	var result app.SceneTimeline
	id := *target.CanvasID
	actor := app.Principal(target)
	store := b.production(b.db)
	service := store
	for attempt := 0; attempt < 3; attempt++ {
		state, err := store.LoadYjs(ctx, actor, id)
		if err != nil {
			return result, businessError(err)
		}
		if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
			return result, domain.ErrNotFound
		}

		nodes := map[uuid.UUID]graph.Node{}
		for _, n := range state.CommandDocument.Nodes {
			nodes[n.ID] = n
		}
		result, err = resolve(b.db, nodes, false)
		if err != nil {
			return result, err
		}
		if digest != "" && result.Digest != digest {
			return result, domain.ErrConflict
		}
		if result.Digest == "" {
			return result, nil
		}
		key, legacy := result.Digest, ""
		if result.EpisodeTitle != "" {
			key, legacy = episodeCutDigests(identity, result)
		}
		command := uuid.NewSHA1(identity, []byte("scene-timeline:"+key))
		if result.ProductBriefID != nil {
			command = productCutCommand(identity)
		}
		accepted, err := store.HasAcceptedYjsCommand(ctx, actor.ID, id, identity, command)
		if err != nil {
			return result, err
		}
		if !accepted && legacy != "" {
			prev := uuid.NewSHA1(identity, []byte("scene-timeline:"+legacy))
			if _, ok := nodes[uuid.NewSHA1(prev, []byte("timeline"))]; ok {
				accepted, err = store.HasAcceptedYjsCommand(ctx, actor.ID, id, identity, prev)
				if err != nil {
					return result, err
				}
				if accepted {
					command = prev
				}
			}
		}
		timelineID := uuid.NewSHA1(command, []byte("timeline"))
		if accepted {
			if nodes[timelineID].NodeType != graph.NodeTypeTimeline {
				continue
			}
			result.TimelineNodeID = &timelineID
			if (result.EpisodeTitle != "" || result.ProductBriefID != nil) && episodeCutComplete(timelineID, nodes[timelineID], result.Shots) {
				result.ExportRevision = state.CommandDocument.Revision
			}
			return result, nil
		}
		if digest == "" {
			return result, nil
		}
		if _, occupied := nodes[timelineID]; occupied {
			return result, domain.ErrConflict
		}
		if !b.hasCanvas() {
			return result, domain.ErrUnavailable
		}
		node, err := sceneTimelineNode(timelineID, result, nodes[result.Shots[0].NodeID], state.CommandDocument.Nodes)
		if err != nil {
			return result, err
		}
		prepared, err := service.PrepareCommands(ctx, actor, id, canvas.YjsCommandInput{
			CommandID: command, SessionID: identity, ExpectedRevision: state.CommandDocument.Revision,
			ExpectedCommitSeq: &state.CommitSeq, Operations: []graph.Operation{{Type: graph.OperationCreateNode, Node: &node}},
		})
		var revisionConflict *canvas.RevisionConflict
		if errors.Is(err, canvas.ErrYjsContention) || errors.As(err, &revisionConflict) {
			continue
		}
		if err != nil {
			return result, businessError(err)
		}
		err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			checked, err := resolve(tx, nodes, true)
			if err != nil {
				return err
			}
			if checked.Digest != digest {
				return domain.ErrConflict
			}
			receipt, err := b.production(tx).CommitCommands(ctx, actor, prepared)
			if err != nil {
				return err
			}
			if result.EpisodeTitle != "" || result.ProductBriefID != nil {
				result.ExportRevision = int64(receipt.ContentRevision)
			}
			if receipt.Status != canvas.YjsReceiptStatusAccepted {
				return canvas.ErrYjsContention
			}
			return nil
		})
		if errors.Is(err, canvas.ErrYjsContention) || errors.As(err, &revisionConflict) || errors.Is(err, canvas.ErrIdempotencyConflict) {
			continue
		}
		if err != nil {
			return result, businessError(err)
		}
		result.TimelineNodeID = &timelineID
		if b.canvasNotify != nil {
			b.canvasNotify(id)
		}
		return result, nil
	}
	return result, domain.ErrConflict
}

func sceneShotBindings(ctx context.Context, store productionCanvas, scope domain.Scope, original draftDelivery, nodes map[uuid.UUID]graph.Node) ([]app.SceneTimelineShot, error) {
	rows := make([]app.SceneTimelineShot, len(original.Nodes))
	for i, item := range original.Nodes {
		shot := &rows[i]
		*shot = app.SceneTimelineShot{NodeID: item.NodeID, Title: item.Title, Status: "missing_shot"}
		if nodes[item.NodeID].NodeType != graph.NodeTypeText {
			continue
		}
		source := nodes[item.NodeID]
		if original.BriefID != nil || original.Source != nil && original.Source.EpisodeID != nil {
			shot.ShotDigest = episodeShotDigest(original.CommandID, source)
		}
		if source.Config.Composer != nil {
			if text, err := source.TextInput(); err == nil {
				shot.Prompt = text.PlainText
			}
		} else if source.Config.Text != nil {
			shot.Prompt = *source.Config.Text
		}
		shot.Status = "missing_video"
		cmd, videoID := shotVideoIDs(item.NodeID)
		video := nodes[videoID]
		if video.NodeType != graph.NodeTypeVideo {
			continue
		}
		accepted, err := store.HasAcceptedYjsCommand(ctx, scope.ActorID, original.CanvasID, original.CommandID, cmd)
		if err != nil {
			return nil, err
		}
		if !accepted {
			continue
		}
		shot.Status = "not_adopted"
		if video.Config.Editor == nil || video.RefType != graph.RefTypeMediaAsset || video.RefID == nil {
			continue
		}
		for _, file := range video.Config.Editor.Files {
			if file.Purpose != "CONTENT" {
				continue
			}
			if file.FileID == *video.RefID {
				shot.AssetID = video.RefID
				shot.Revision, _ = strconv.ParseInt(file.Version, 10, 64)
			}
			break
		}
		if (original.BriefID != nil || original.Source != nil && original.Source.EpisodeID != nil) && shot.AssetID != nil {
			ok, err := reviewedTake(ctx, store, scope, original, video, *shot)
			if err != nil {
				return nil, err
			}
			if !ok {
				shot.Status = "needs_review"
			}
		}
	}
	return rows, nil
}

func sceneInputs(ctx context.Context, db *gorm.DB, scope domain.Scope, original draftDelivery, shots []app.SceneTimelineShot, lock bool) (app.SceneTimeline, error) {
	result := app.SceneTimeline{CanvasID: original.CanvasID, Shots: slices.Clone(shots), FPS: 24}
	project := scope.ProjectID
	assets := pgmedia.NewDeliveryAssets(db)
	read := assets.ReadDeliveryAssets
	if lock {
		read = assets.LockDeliveryAssets
	}
	ratio, err := pgworkspace.ReadProjectAspectRatio(ctx, db, project, lock)
	if err != nil {
		return result, err
	}
	result.AspectRatio = ratio
	var ids []uuid.UUID
	for _, shot := range shots {
		if shot.AssetID != nil {
			ids = append(ids, *shot.AssetID)
		}
	}
	facts, err := read(ctx, project, ids)
	if err != nil {
		return result, err
	}
	reader := pgmedia.NewScopedStore(db, mediawire.NewMediaWorkerScopeAccess)
	actor := mediawire.Actor(app.Principal(scope))
	ready := 0
	var total int64
	for i := range result.Shots {
		shot := &result.Shots[i]
		if shot.AssetID == nil {
			continue
		}
		asset := facts[*shot.AssetID]
		current, err := reader.FindAsset(ctx, actor, project, *shot.AssetID)
		if err != nil && !errors.Is(err, media.ErrNotFound) {
			return result, businessError(err)
		}
		if err != nil || !sceneTakeReady(current, asset, shot.Revision) {
			shot.Status = "stale_asset"
			continue
		}
		shot.SHA256 = asset.Content.SHA256
		shot.DurationMS = int64(*current.DurationMS)
		if shot.Status == "needs_review" {
			continue
		}
		shot.Status = "ready"
		total += shot.DurationMS
		ready++
	}
	if ready == len(shots) && total <= graph.MaxTimelineDurationMS {
		result.Digest = sceneDigest(original.CommandID, result)
	}
	return result, nil
}

func sceneTakeReady(current mediadomain.MediaAsset, a media.DeliveryAsset, revision int64) bool {
	if !current.CanReference() || current.Kind != mediadomain.KindVideo || current.DurationMS == nil || current.SHA256 == nil {
		return false
	}
	duration := int64(*current.DurationMS)
	return revision > 0 && current.Revision == revision && a.Revision == revision && a.Ready &&
		duration >= graph.MinTimelineClipDurationMS && duration <= graph.MaxTimelineDurationMS &&
		a.Content.SizeBytes > 0 && a.Content.SizeBytes == current.ByteSize &&
		a.Location != nil && a.Location.SHA256 != nil && a.Content.SHA256 == *current.SHA256 && *a.Location.SHA256 == *current.SHA256
}

func sceneTimelineNode(id uuid.UUID, scene app.SceneTimeline, first graph.Node, existing []graph.Node) (graph.Node, error) {
	track := uuid.NewSHA1(id, []byte("video-track"))
	timeline := (domain.GoalDeliverySpec{AspectRatio: scene.AspectRatio, FPS: scene.FPS}).TimelineConfig()
	label, titlePrefix := "本场分镜", "本场时间线 · "
	if scene.ProductBriefID != nil {
		label, titlePrefix = "商品分镜", "新品短片 · "
	}
	if scene.EpisodeTitle != "" {
		label, titlePrefix = "整集分镜", scene.EpisodeTitle+" · 整集时间线"
	}
	timeline.Snapping = true
	timeline.Tracks = []graph.TimelineTrack{{ID: track, Kind: "video", Label: label, Visible: true}}
	if scene.EpisodeTitle != "" {
		timeline.Tracks = append(timeline.Tracks,
			graph.TimelineTrack{ID: uuid.NewSHA1(id, []byte("dialogue-track")), Kind: "audio", Label: "对白", Visible: true},
			graph.TimelineTrack{ID: uuid.NewSHA1(id, []byte("music-track")), Kind: "audio", Label: "配乐", Visible: true},
			graph.TimelineTrack{ID: uuid.NewSHA1(id, []byte("subtitle-track")), Kind: "subtitle", Label: "字幕", Visible: true})
	}
	var start int64
	for _, shot := range scene.Shots {
		duration := shot.DurationMS
		timeline.Clips = append(timeline.Clips, graph.TimelineClip{
			ID: uuid.NewSHA1(id, shot.NodeID[:]), TrackID: track, Kind: "video", Title: shot.Title,
			AssetID: shot.AssetID, AssetSHA256: shot.SHA256, StartMS: start, DurationMS: duration, SourceDurationMS: &duration, Volume: 1,
		})
		if scene.EpisodeTitle != "" {
			if clip, ok := episodeCaption(shot, uuid.NewSHA1(id, []byte("subtitle-track")), start); ok {
				timeline.Clips = append(timeline.Clips, clip)
			}
		}
		start += duration
	}
	if err := timeline.Validate(); err != nil {
		return graph.Node{}, domain.ErrInvalid
	}
	title := []rune(titlePrefix)
	if scene.EpisodeTitle == "" {
		title = []rune(titlePrefix + scene.Shots[0].Title)
	}
	w, h := graph.TimelineSize()
	x, y := belowSource(existing, first, *w, *h)
	return graph.Node{
		Width: w, Height: h,
		ID: id, Title: string(title[:min(len(title), 128)]), NodeType: graph.NodeTypeTimeline, NodeAction: graph.NodeActionTool,
		X: x, Y: y, Config: graph.NodeConfig{Timeline: &timeline},
	}, nil
}
