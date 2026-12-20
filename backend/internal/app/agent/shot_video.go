package agent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// PrepareShotVideo creates one editable input per delivered shot. Reopening it
// preserves any changes to the video input, including subsequent user choices.
func (b *Boundary) PrepareShotVideo(ctx context.Context, a domain.Authority, node uuid.UUID) (app.ShotVideoDraft, error) {
	draft, err := b.prepareShotMedia(ctx, a, node, graph.NodeTypeVideo)
	return draft.video(), err
}

// PrepareShotImage opens a standalone first-frame draft for one shot. It never
// binds a candidate to a video or creates a generation order.
func (b *Boundary) PrepareShotImage(ctx context.Context, a domain.Authority, node uuid.UUID) (app.ShotImageDraft, error) {
	draft, err := b.prepareShotMedia(ctx, a, node, graph.NodeTypeImage)
	return app.ShotImageDraft{CanvasID: draft.CanvasID, ShotID: draft.ShotID, SourceNodeID: draft.SourceNodeID, ImageNodeID: draft.NodeID}, err
}

type shotMediaDraft struct {
	CanvasID, ShotID, SourceNodeID, NodeID uuid.UUID
	Kind                                   string
}

func (d shotMediaDraft) video() app.ShotVideoDraft {
	return app.ShotVideoDraft{CanvasID: d.CanvasID, ShotID: d.ShotID, SourceNodeID: d.SourceNodeID, VideoNodeID: d.NodeID}
}

func (b *Boundary) prepareShotMedia(ctx context.Context, a domain.Authority, node uuid.UUID, kind string) (shotMediaDraft, error) {
	var result shotMediaDraft
	if a.Scope.CanvasID == nil {
		return result, domain.ErrNotFound
	}
	target, err := b.canvasTargetScope(ctx, b.db, a.Scope)
	if err != nil {
		return result, err
	}
	id := *target.CanvasID
	// Retried runs receive the original command ID; only a receipt from this
	// authorized run may identify a node as a shot.
	var original shotOrigin
	read := b.db.WithContext(ctx).Raw(`SELECT (r.result->>'command_id')::uuid AS command_id, r.result->'source' AS source,r.result->>'brief_id' AS brief_id
		FROM agent_business.call_receipt r
		WHERE r.root_run_id=? AND r.name='canvas_append_drafts' AND r.status='completed'
		AND r.result->>'canvas_id'=? AND r.result->>'status' IN ('written','reused')
		AND r.result->'nodes' @> jsonb_build_array(jsonb_build_object('kind','shot','node_id',?::text))
		LIMIT 1`, a.RootRunID, id.String(), node.String()).Scan(&original)
	if read.Error != nil {
		return result, read.Error
	}
	if read.RowsAffected != 1 || original.CommandID == uuid.Nil {
		return result, domain.ErrNotFound
	}
	if original.BriefID != nil {
		delivery, err := b.sceneDelivery(ctx, a, id, original.CommandID)
		if err != nil {
			return result, err
		}
		original.Product = &delivery
	}
	if len(original.Source) > 0 {
		var pin scriptExcerptPin
		if err = json.Unmarshal(original.Source, &pin); err != nil {
			return result, domain.ErrInvalid
		}
		if _, err = b.scriptExcerpt(ctx, target, pin); err != nil {
			return result, err
		}
	}
	return b.prepareDeliveredMedia(ctx, target, node, original, nil, kind)
}

type shotOrigin struct {
	BriefID   *uuid.UUID
	Product   *draftDelivery `gorm:"-"`
	CommandID uuid.UUID
	Source    []byte
}

func (b *Boundary) prepareDeliveredVideo(ctx context.Context, target domain.Scope, node uuid.UUID, original shotOrigin, review *app.EpisodeTakeChoice) (app.ShotVideoDraft, error) {
	draft, err := b.prepareDeliveredMedia(ctx, target, node, original, review, graph.NodeTypeVideo)
	return draft.video(), err
}

func (b *Boundary) prepareDeliveredMedia(ctx context.Context, target domain.Scope, node uuid.UUID, original shotOrigin, review *app.EpisodeTakeChoice, kind string) (shotMediaDraft, error) {
	id := *target.CanvasID
	shot := draftShotID(node)
	command, mediaID := shotMediaIDs(node, kind)
	result := shotMediaDraft{
		CanvasID: id, ShotID: shot, SourceNodeID: node,
		NodeID: mediaID, Kind: kind,
	}
	actor := app.Principal(target)
	store := b.production(b.db)
	service := store
	for attempt := 0; attempt < 3; attempt++ {
		// Read the receipt before the graph. A concurrent commit between the
		// reads is resolved on the next attempt without replacing its input.
		accepted, err := store.HasAcceptedYjsCommand(ctx, actor.ID, id, original.CommandID, command)
		if err != nil {
			return result, err
		}
		state, err := store.LoadYjs(ctx, actor, id)
		if err != nil {
			return result, businessError(err)
		}
		if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
			return result, domain.ErrNotFound
		}
		nodes := state.CommandDocument.Nodes
		if original.Product != nil {
			if _, err := verifyPackaging(ctx, b.db, target, *original.Product, productNodes(nodes), false); err != nil {
				return result, err
			}
		}
		source := slices.IndexFunc(nodes, func(n graph.Node) bool { return n.ID == node && n.NodeType == graph.NodeTypeText })
		if source < 0 {
			return result, domain.ErrNotFound
		}
		if review != nil && (review.ShotDigest != episodeShotDigest(original.CommandID, nodes[source]) || (!accepted && review.PreviousAssetID != nil)) {
			return result, domain.ErrConflict
		}
		media := slices.IndexFunc(nodes, func(n graph.Node) bool { return n.ID == result.NodeID })
		if accepted {
			if media < 0 || nodes[media].NodeType != kind || !shotDraftLink(state.CommandDocument.Edges, node, result.NodeID) {
				return result, domain.ErrNotFound
			}
			return result, nil
		}
		if media >= 0 {
			continue
		}
		if !b.hasCanvas() {
			return result, domain.ErrUnavailable
		}
		ops, err := shotMediaOperations(nodes[source], result, nodes)
		if err != nil {
			return result, err
		}
		if len(original.Source) > 0 {
			var pin scriptExcerptPin
			if e := json.Unmarshal(original.Source, &pin); e != nil {
				return result, e
			}
			if pin.EpisodeID != nil {
				defs, e := episodeDefinitions(ctx, b.db, target, pin, false)
				if e != nil {
					return result, e
				}
				if len(defs) > 0 {
					draft := ops[0].Node.Config.Draft.Composer
					draft.Document.Content = append(draft.Document.Content, prompt.NewTextDraft("本集设定（仅用于出场主体）\n"+continuityText(defs)).Document.Content...)
					if err := addEpisodeImages(draft, defs); err != nil {
						return result, err
					}
				}
			}
		}
		prepared, err := service.PrepareCommands(ctx, actor, id, canvas.YjsCommandInput{
			CommandID: command, SessionID: original.CommandID, Operations: ops,
			ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq,
		})
		if errors.Is(err, canvas.ErrYjsContention) {
			continue
		}
		if err != nil {
			return result, businessError(err)
		}
		var receipt canvas.YjsReceipt
		if original.Product != nil {
			err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				if _, e := verifyPackaging(ctx, tx, target, *original.Product, productNodes(nodes), true); e != nil {
					return e
				}
				var e error
				receipt, e = b.production(tx).CommitCommands(ctx, actor, prepared)
				return e
			})
		} else {
			receipt, err = service.CommitCommands(ctx, actor, prepared)
		}
		if errors.Is(err, canvas.ErrYjsContention) || errors.Is(err, canvas.ErrIdempotencyConflict) {
			continue
		}
		if err != nil {
			return result, businessError(err)
		}
		if receipt.Status != canvas.YjsReceiptStatusAccepted || receipt.UpdateID != command || int64(receipt.ContentRevision) <= state.CommandDocument.Revision {
			continue
		}
		if b.canvasNotify != nil {
			b.canvasNotify(id)
		}
		return result, nil
	}
	return result, domain.ErrConflict
}

func shotVideoIDs(node uuid.UUID) (uuid.UUID, uuid.UUID) {
	command := uuid.NewSHA1(draftShotID(node), []byte("canvas:prepare-video"))
	return command, uuid.NewSHA1(command, []byte("video"))
}

func shotMediaIDs(node uuid.UUID, kind string) (uuid.UUID, uuid.UUID) {
	if kind == graph.NodeTypeImage {
		cmd := uuid.NewSHA1(draftShotID(node), []byte("canvas:prepare-first-frame"))
		return cmd, uuid.NewSHA1(cmd, []byte("image"))
	}
	return shotVideoIDs(node)
}

func shotDraftLink(edges []graph.Edge, source, target uuid.UUID) bool {
	id := uuid.NewSHA1(target, []byte("source"))
	return slices.ContainsFunc(edges, func(e graph.Edge) bool {
		if e.ID != id || e.SourceNodeID != source || e.TargetNodeID != target || e.EdgeType != "annotation" {
			return false
		}
		var link graph.EditorConnection
		return json.Unmarshal(e.Binding, &link) == nil && link.SchemaVersion == 1 && link.FromPortID == "text" && link.ToPortID == "prompt" && link.Purpose == "PROMPT" && link.Binding.Kind == "NODE_VALUE"
	})
}

func shotMediaOperations(source graph.Node, target shotMediaDraft, nodes []graph.Node) ([]graph.Operation, error) {
	var draft prompt.Draft
	switch {
	case source.Config.Composer != nil:
		input, err := source.TextInput()
		if err != nil {
			return nil, domain.ErrInvalid
		}
		draft = input.Draft
		draft.ModelVersion, draft.Mode, draft.CinemaKit = nil, nil, nil
		draft.Params = map[string]any{}
	case source.Config.Text != nil && strings.TrimSpace(*source.Config.Text) != "":
		draft = prompt.NewTextDraft(*source.Config.Text)
	default:
		return nil, domain.ErrInvalid
	}
	// Structured shot lists have separate prompts. Preserve the complete
	// legacy or rich input whenever extracting one line could discard references.
	if len(draft.References) == 0 {
		field := "video_prompt"
		if target.Kind == graph.NodeTypeImage {
			field = "image_prompt"
		}
		if value, _, _, err := shotFieldValue(source.Config, field, nil); err == nil {
			draft = prompt.NewTextDraft(value)
		}
	}
	shotKey, err := json.Marshal(target.ShotID)
	if err != nil {
		return nil, err
	}
	height := 240.0
	if source.Height != nil {
		height = *source.Height
	}
	w, h := 380.0, 240.0
	prefix := "视频 · "
	if target.Kind == graph.NodeTypeImage {
		prefix = "首帧 · "
	}
	title := []rune(prefix + source.Title)
	y := source.Y + height + 32
	// Reserve a free row for each independently requested draft. Do not move
	// other cards or snap an author's existing composition back to the grid.
	for _, n := range nodes {
		nw, nh := 380.0, 240.0
		if n.Width != nil {
			nw = *n.Width
		}
		if n.Height != nil {
			nh = *n.Height
		}
		if n.X < source.X+w && source.X < n.X+nw && n.Y+nh+32 > y {
			y = n.Y + nh + 32
		}
	}
	media := graph.Node{
		ID: target.NodeID, Title: string(title[:min(128, len(title))]),
		NodeType: target.Kind, NodeAction: graph.NodeActionResource,
		X: source.X, Y: y, Width: &w, Height: &h,
		Config: graph.NodeConfig{
			Draft: &graph.Draft{Composer: &draft},
			Editor: &graph.EditorConfig{SchemaVersion: 1, Parameters: &graph.EditorParameters{
				Mode: "GENERATE", Values: map[string]json.RawMessage{"shotDraftId": shotKey},
			}},
		},
	}
	binding, err := json.Marshal(graph.EditorConnection{SchemaVersion: 1, FromPortID: "text", ToPortID: "prompt", Purpose: "PROMPT", Binding: graph.EditorBinding{Kind: "NODE_VALUE"}})
	if err != nil {
		return nil, err
	}
	edge := graph.Edge{ID: uuid.NewSHA1(target.NodeID, []byte("source")), EdgeType: "annotation", SourceNodeID: source.ID, TargetNodeID: target.NodeID, Binding: binding}
	return []graph.Operation{{Type: graph.OperationCreateNode, Node: &media}, {Type: "connect", Edge: &edge}}, nil
}

func addEpisodeImages(draft *prompt.Draft, defs []app.EpisodeDefinition) error {
	for _, def := range defs {
		if def.ImageID == nil {
			continue
		}
		id := uuid.NewSHA1(def.EntryID, []byte("episode-reference:"+def.VersionID.String()+":"+def.ImageSHA256)).String()
		if !slices.ContainsFunc(draft.References, func(r prompt.Reference) bool { return r.ID == id }) {
			draft.LabelState.HighWater["image"]++
			draft.LabelState.Allocations[id] = prompt.LabelAllocation{LabelKind: "image", Ordinal: draft.LabelState.HighWater["image"]}
			draft.References = append(draft.References, prompt.Reference{ID: id, Source: prompt.ReferenceSource{Kind: "media", SourceID: def.ImageID.String(), SourceVersion: strconv.FormatInt(def.ImageRevision, 10)}, BindingGeneration: 1, MediaKind: "image", Role: "reference_image", Order: len(draft.References)})
		}
		draft.Document.Content = append(draft.Document.Content, prompt.Paragraph{Type: "paragraph", Content: []prompt.Inline{{Type: "text", Text: def.Name + "参考图 "}, {Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: id}}}})
	}
	return draft.Validate()
}
