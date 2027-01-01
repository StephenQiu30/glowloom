package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

const appendCanvasDraftsTool = "canvas_append_drafts"

var draftCardLabels = map[string]string{
	"script": "剧本解析", "character": "角色", "scene": "场景", "prop": "道具", "shot": "分镜",
}

const maxDraftCards = 100

type draftCard struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

type draftNodeReceipt struct {
	ShotID   *uuid.UUID `json:"shot_id,omitempty"`
	NodeID   uuid.UUID  `json:"node_id"`
	Position int        `json:"position"`
	Kind     string     `json:"kind"`
	Title    string     `json:"title"`
}

type draftDelivery struct {
	EpisodeID  *uuid.UUID         `json:"episode_id,omitempty"`
	Candidates []stagedAsset      `json:"candidates,omitempty"`
	BriefID    *uuid.UUID         `json:"brief_id,omitempty"`
	Source     *scriptExcerptPin  `json:"source,omitempty"`
	Status     string             `json:"status"`
	CanvasID   uuid.UUID          `json:"canvas_id"`
	CommandID  uuid.UUID          `json:"command_id"`
	Revision   canvas.Revision    `json:"content_revision,omitempty"`
	CommitSeq  canvas.Revision    `json:"commit_seq,omitempty"`
	Nodes      []draftNodeReceipt `json:"nodes,omitempty"`
}

type appendCanvasDraftsInput struct {
	EpisodeBatch bool              `json:"episode_batch,omitempty"`
	Source       *scriptExcerptPin `json:"source,omitempty"`
	OperationID  uuid.UUID         `json:"operation_id"`
	SourceRunID  uuid.UUID         `json:"source_run_id"`
	Cards        []draftCard       `json:"cards"`
}

func (b *Boundary) appendCanvasDrafts(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if !b.hasCanvas() || in.MaxMicros != 0 || in.Call.InputHash != domain.Hash(in.Input) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	var input appendCanvasDraftsInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallReceipt{}, err
	}
	if input.OperationID == uuid.Nil || input.SourceRunID == uuid.Nil || len(input.Cards) == 0 || len(input.Cards) > maxDraftCards {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	for _, card := range input.Cards {
		if draftCardLabels[card.Kind] == "" || strings.TrimSpace(card.Title) == "" || utf8.RuneCountInString(card.Title) > 100 || strings.TrimSpace(card.Text) == "" || utf8.RuneCountInString(card.Text) > 4000 {
			return domain.CallReceipt{}, domain.ErrInvalid
		}
	}
	grant, err := b.Store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	if grant.Scope.CanvasID == nil {
		return domain.CallReceipt{}, domain.ErrNotFound
	}
	if input.SourceRunID != grant.RootRunID {
		source, err := b.Store.CurrentAuthority(ctx, input.SourceRunID)
		if err != nil {
			return domain.CallReceipt{}, err
		}
		current, err := b.Store.CurrentAuthority(ctx, grant.RootRunID)
		if err != nil {
			return domain.CallReceipt{}, err
		}
		if source.SessionID != current.SessionID || source.Scope.ActorID != grant.Scope.ActorID ||
			source.Scope.ProjectID != grant.Scope.ProjectID || source.Scope.ScopeID != grant.Scope.ScopeID ||
			source.Scope.OrgID != grant.Scope.OrgID || source.Scope.CanvasID == nil || *source.Scope.CanvasID != *grant.Scope.CanvasID {
			return domain.CallReceipt{}, domain.ErrNotFound
		}
	}
	if input.Source != nil {
		if _, err := b.scriptExcerpt(ctx, grant.Scope, *input.Source); err != nil {
			return domain.CallReceipt{}, err
		}
	}
	id := *grant.Scope.CanvasID
	target, err := b.canvasTargetScope(ctx, b.db, grant.Scope)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	actor := app.Principal(target)
	sessionKey := input.SourceRunID
	if input.EpisodeBatch {
		if input.Source == nil || input.Source.EpisodeID == nil || len(input.Cards) != 3 {
			return domain.CallReceipt{}, domain.ErrInvalid
		}
		for _, c := range input.Cards {
			if c.Kind != "shot" {
				return domain.CallReceipt{}, domain.ErrInvalid
			}
		}
		if _, err := b.episodeDefinitions(ctx, b.db, grant.Scope, *input.Source, false); err != nil {
			return domain.CallReceipt{}, err
		}
		sessionKey = uuid.NewSHA1(grant.Scope.ActorID, []byte("episode-storyboard:"+domain.ContentHash(input.Source)))
	}
	command := uuid.NewSHA1(sessionKey, []byte("canvas:append-drafts"))
	store := b.production(b.db)
	state, err := store.LoadYjs(ctx, actor, id)
	if err != nil {
		return domain.CallReceipt{}, businessError(err)
	}
	if state.Document.ProjectID != target.ProjectID || !state.Document.Permissions.Write {
		return domain.CallReceipt{}, domain.ErrNotFound
	}
	accepted, err := store.HasAcceptedYjsCommand(ctx, actor.ID, id, sessionKey, command)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	var prepared productionCommand
	if !accepted {
		ops := draftCardOperations(input.Cards, state.CommandDocument.Nodes, command)
		if err := b.bindVisualContext(ctx, grant.Scope, input.Source, ops); err != nil {
			return domain.CallReceipt{}, err
		}
		brief, _, e := agentpg.CreativeBrief(b.db.WithContext(ctx), grant.RootRunID, productReadTool)
		if e != nil {
			return domain.CallReceipt{}, e
		}
		if brief != nil {
			product, e := loadApprovedProduct(ctx, b.db, grant.Scope, *brief, *brief, false)
			if e != nil {
				return domain.CallReceipt{}, e
			}
			if e = bindPackaging(ops, product); e != nil {
				return domain.CallReceipt{}, e
			}
		}
		prepared, err = store.PrepareCommands(ctx, actor, id, canvas.YjsCommandInput{
			CommandID: command, SessionID: sessionKey, ExpectedRevision: int64(state.Document.Revision), ExpectedCommitSeq: &state.CommitSeq,
			Operations: ops,
		})
		if err != nil {
			return domain.CallReceipt{}, businessError(err)
		}
	}
	receipt, err := b.Store.ExecuteAtomicTool(ctx, appendCanvasDraftsTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		brief, err := productDraft(tx, s, grant.RootRunID, input)
		if err != nil {
			return domain.CallResult{}, err
		}
		current, err := b.canvasTargetScope(ctx, tx, s)
		if err != nil {
			return domain.CallResult{}, err
		}
		actor := app.Principal(current)
		txStore := b.production(tx)
		accepted, err := txStore.HasAcceptedYjsCommand(ctx, actor.ID, id, sessionKey, command)
		if err != nil {
			return domain.CallResult{}, err
		}
		delivery := draftDelivery{BriefID: brief, Status: "reused", CanvasID: id, CommandID: command}
		if accepted {
			// An earlier retry may own the original delivery. Its receipt survives edits or deletion.
			previous, err := agentpg.ReadOriginalDraftReceipt(ctx, tx, id, command)
			if err != nil {
				return domain.CallResult{}, err
			}
			if len(previous) > 0 {
				if err := json.Unmarshal(previous, &delivery); err != nil {
					return domain.CallResult{}, err
				}
				if len(delivery.Nodes) == 0 || delivery.Revision < 1 || delivery.CommandID != command || delivery.CanvasID != id {
					return domain.CallResult{}, domain.ErrConflict
				}
				delivery.Status = "reused"
			} else {
				// An independent Canvas commit can survive a rollback of this
				// tool transaction. Re-submit only the original stale command.
				// The owner compares its permanent request hash before replay.
				if txStore.bindings == nil || brief != nil || (!input.EpisodeBatch && input.SourceRunID != grant.RootRunID) {
					return domain.CallResult{}, domain.ErrConflict
				}
				replay, e := replayDraftCommand(state.CommandDocument, state.CommitSeq, input.Cards, sessionKey, command)
				if e != nil {
					return domain.CallResult{}, e
				}
				prepared, e = txStore.PrepareCommands(ctx, actor, id, replay)
				if e != nil {
					return domain.CallResult{}, businessError(e)
				}
			}
		}
		if len(delivery.Nodes) == 0 {
			result, err := txStore.CommitCommands(ctx, actor, prepared)
			if err != nil {
				return domain.CallResult{}, businessError(err)
			}
			if result.Status != canvas.YjsReceiptStatusAccepted || result.UpdateID != command || result.ContentRevision < 1 || result.CommitSeq < 1 {
				return domain.CallResult{}, errors.Join(domain.ErrConflict, canvas.ErrYjsContention)
			}
			if input.Source != nil && input.Source.EpisodeID != nil {
				if _, e := b.episodeDefinitions(ctx, tx, s, *input.Source, true); e != nil {
					return domain.CallResult{}, e
				}
			}
			delivery.Source = input.Source
			delivery.Status, delivery.Revision, delivery.CommitSeq = "written", result.ContentRevision, result.CommitSeq
			for i, card := range input.Cards {
				node := draftNodeReceipt{NodeID: draftNodeID(command, i), Position: i, Kind: card.Kind, Title: strings.TrimSpace(card.Title)}
				if card.Kind == "shot" {
					shot := draftShotID(node.NodeID)
					node.ShotID = &shot
				}
				delivery.Nodes = append(delivery.Nodes, node)
			}
		}
		body, err := json.Marshal(delivery)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: body}, err
	})
	if err == nil && b.canvasNotify != nil {
		b.canvasNotify(id)
	}
	return receipt, err
}

// replayDraftCommand reconstructs only the most recent append. The older
// baseline cannot create nodes on a newer graph. Missing cards, edited text
// or a changed batch must never be promoted into a new business receipt.
func replayDraftCommand(doc canvasdomain.Document, seq canvas.Revision, cards []draftCard, session, command uuid.UUID) (canvas.YjsCommandInput, error) {
	if doc.Revision <= 1 || seq < 1 || len(cards) == 0 {
		return canvas.YjsCommandInput{}, domain.ErrConflict
	}
	current := make(map[uuid.UUID]canvasdomain.Node, len(cards))
	for i := range cards {
		current[draftNodeID(command, i)] = canvasdomain.Node{}
	}
	before := make([]canvasdomain.Node, 0, len(doc.Nodes))
	next := draftNodeID(command, len(cards))
	for _, node := range doc.Nodes {
		if node.ID == next {
			return canvas.YjsCommandInput{}, domain.ErrConflict
		}
		if _, ok := current[node.ID]; ok {
			current[node.ID] = node
		} else {
			before = append(before, node)
		}
	}
	ops := draftCardOperations(cards, before, command)
	for _, op := range ops {
		n := current[op.Node.ID]
		_, actual := draftContent(command, n)
		_, expected := draftContent(command, *op.Node)
		if n.NodeType != op.Node.NodeType || n.Title != op.Node.Title || actual == "" || actual != expected {
			return canvas.YjsCommandInput{}, domain.ErrConflict
		}
	}
	previous := seq - 1
	return canvas.YjsCommandInput{CommandID: command, SessionID: session, ExpectedRevision: doc.Revision - 1, ExpectedCommitSeq: &previous, Operations: ops}, nil
}

func draftNodeID(command uuid.UUID, position int) uuid.UUID {
	return uuid.NewSHA1(command, []byte(strconv.Itoa(position)))
}

func draftCardOperations(cards []draftCard, existing []canvasdomain.Node, command uuid.UUID) []canvasdomain.Operation {
	frames := make([]canvasBox, len(cards))
	operations := make([]canvasdomain.Operation, 0, len(cards))
	shots, position := 0, 0
	assetSet := false
	for _, card := range cards {
		switch card.Kind {
		case "shot":
			shots++
		case "character", "prop":
			assetSet = true
		case "scene":
			_, prompt := assetText(card.Text)
			assetSet = assetSet || prompt != ""
		}
	}
	for index, card := range cards {
		text := strings.TrimSpace(card.Text)
		config := canvasdomain.NodeConfig{Text: &text}
		if card.Kind == "shot" {
			text = shotCardText(text)
			position++
			// The collaborative document is the only copy of the script. This
			// presentation hint does not grant access to a shot or its media.
			view, _ := json.Marshal(map[string]any{
				"version": 1, "board": command, "position": position, "count": shots,
			})
			config.Editor = &canvasdomain.EditorConfig{
				SchemaVersion: 1,
				Parameters: &canvasdomain.EditorParameters{
					Mode: "MANUAL", Values: map[string]json.RawMessage{"storyboard": view},
				},
			}
		}
		kind := canvasdomain.NodeTypeText
		title := draftCardLabels[card.Kind] + " · " + strings.TrimSpace(card.Title)
		// A standalone scene heading before shots is a storyboard note. A
		// combined asset and shot delivery still needs editable image drafts.
		if card.Kind == "character" || card.Kind == "prop" || (card.Kind == "scene" && (shots == 0 || assetSet)) {
			kind = canvasdomain.NodeTypeImage
			title = strings.TrimSpace(card.Title)
			config = visualDraft(card, &frames[index])
		} else {
			frames[index].w, frames[index].h = newCardSize(kind, text)
		}
		if card.Kind == "shot" {
			frames[index].w = max(360, frames[index].w)
			frames[index].h = storyboardHeight(text)
		}
		operations = append(operations, canvasdomain.Operation{
			Type: canvasdomain.OperationCreateNode,
			Node: &canvasdomain.Node{
				ID:       draftNodeID(command, index),
				Title:    title,
				NodeType: kind, NodeAction: canvasdomain.NodeActionResource,
				Config: config,
			},
		})
	}
	arrangeGrid(frames, canvasGridColumns)
	x, y := canvasdomain.PositionAfterNodes(existing)
	for i, frame := range frames {
		n := operations[i].Node
		n.X, n.Y = x+frame.x, y+frame.y
		n.Width, n.Height = &frame.w, &frame.h
	}
	return operations
}

// The compact view has a single header. Prompt and source details expand
// inside the node, so their length should not space out the whole grid.
func storyboardHeight(text string) float64 {
	lines, details := 0, false
	for _, line := range strings.Split(text, "\n") {
		label, body, found := strings.Cut(line, "：")
		if !found {
			label, body, found = strings.Cut(line, ":")
		}
		if !found {
			body = line
		} else {
			switch label {
			case "运镜", "景别", "时长":
				continue
			case "首帧提示词", "视频提示词", "原文", "原文出处":
				details = true
				continue
			case "对白":
				if body == "无" || body == "无对白" || body == "待补充" {
					continue
				}
			}
		}
		lines += (utf8.RuneCountInString(body) + 18) / 19
	}
	h := 108 + 24*lines
	if details {
		h += 40
	}
	return float64(min(400, max(200, h)))
}
