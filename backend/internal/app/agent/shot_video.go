package agent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// PrepareShotVideo creates one editable input per delivered shot. Reopening it
// preserves any changes to the video input, including subsequent user choices.
func (b *Boundary) PrepareShotVideo(ctx context.Context, a domain.Authority, node uuid.UUID) (app.ShotVideoDraft, error) {
	var result app.ShotVideoDraft
	if a.Scope.CanvasID == nil {
		return result, domain.ErrNotFound
	}
	target, err := canvasTargetScope(ctx, b.db, a.Scope)
	if err != nil {
		return result, err
	}
	id := *target.CanvasID
	// Retried runs receive the original command ID; only a receipt from this
	// authorized run may identify a node as a shot.
	var original shotOrigin
	read := b.db.WithContext(ctx).Raw(`SELECT (r.result->>'command_id')::uuid AS command_id, r.result->'source' AS source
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
	return b.prepareDeliveredVideo(ctx, target, node, original)
}

type shotOrigin struct {
	CommandID uuid.UUID
	Source    []byte
}

func (b *Boundary) prepareDeliveredVideo(ctx context.Context, target domain.Scope, node uuid.UUID, original shotOrigin) (app.ShotVideoDraft, error) {
	var result app.ShotVideoDraft
	id := *target.CanvasID
	shot := draftShotID(node)
	command, videoID := shotVideoIDs(node)
	result = app.ShotVideoDraft{
		CanvasID: id, ShotID: shot, SourceNodeID: node,
		VideoNodeID: videoID,
	}
	actor := app.Principal(target)
	store := canvasStore(b.db)
	service := canvas.NewYjsService(store, b.canvasRuntime)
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
		source := slices.IndexFunc(nodes, func(n graph.Node) bool { return n.ID == node && n.NodeType == graph.NodeTypeText })
		if source < 0 {
			return result, domain.ErrNotFound
		}
		video := slices.IndexFunc(nodes, func(n graph.Node) bool { return n.ID == result.VideoNodeID })
		if accepted {
			if video < 0 || nodes[video].NodeType != graph.NodeTypeVideo {
				return result, domain.ErrNotFound
			}
			return result, nil
		}
		if video >= 0 {
			continue
		}
		if b.canvasRuntime == nil {
			return result, domain.ErrUnavailable
		}
		ops, err := shotVideoOperations(nodes[source], result)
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
		receipt, err := service.CommitCommands(ctx, actor, prepared)
		if errors.Is(err, canvas.ErrYjsContention) || errors.Is(err, canvas.ErrIdempotencyConflict) {
			continue
		}
		if err != nil {
			return result, businessError(err)
		}
		if receipt.Status != canvas.YjsReceiptStatusAccepted {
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

func shotVideoOperations(source graph.Node, target app.ShotVideoDraft) ([]graph.Operation, error) {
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
	shotKey, err := json.Marshal(target.ShotID)
	if err != nil {
		return nil, err
	}
	height := 240.0
	if source.Height != nil {
		height = *source.Height
	}
	w, h := 380.0, 240.0
	title := []rune("视频 · " + source.Title)
	video := graph.Node{
		ID: target.VideoNodeID, Title: string(title[:min(128, len(title))]),
		NodeType: graph.NodeTypeVideo, NodeAction: graph.NodeActionResource,
		X: source.X, Y: source.Y + height + 32, Width: &w, Height: &h,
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
	edge := graph.Edge{ID: uuid.NewSHA1(target.VideoNodeID, []byte("source")), EdgeType: "annotation", SourceNodeID: source.ID, TargetNodeID: target.VideoNodeID, Binding: binding}
	return []graph.Operation{{Type: graph.OperationCreateNode, Node: &video}, {Type: "connect", Edge: &edge}}, nil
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
