package agent

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

const appendCanvasDraftsTool = "canvas_append_drafts"

var draftCardLabels = map[string]string{
	"script": "剧本解析", "character": "角色", "scene": "场景", "prop": "道具", "shot": "分镜",
}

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
	Source    *scriptExcerptPin  `json:"source,omitempty"`
	Status    string             `json:"status"`
	CanvasID  uuid.UUID          `json:"canvas_id"`
	CommandID uuid.UUID          `json:"command_id"`
	Revision  canvas.Revision    `json:"content_revision,omitempty"`
	CommitSeq canvas.Revision    `json:"commit_seq,omitempty"`
	Nodes     []draftNodeReceipt `json:"nodes,omitempty"`
}

type appendCanvasDraftsInput struct {
	EpisodeBatch bool              `json:"episode_batch,omitempty"`
	Source       *scriptExcerptPin `json:"source,omitempty"`
	OperationID  uuid.UUID         `json:"operation_id"`
	SourceRunID  uuid.UUID         `json:"source_run_id"`
	Cards        []draftCard       `json:"cards"`
}

func (b *Boundary) appendCanvasDrafts(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if b.canvasRuntime == nil || in.MaxMicros != 0 || in.Call.InputHash != domain.Hash(in.Input) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	var input appendCanvasDraftsInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallReceipt{}, err
	}
	if input.OperationID == uuid.Nil || input.SourceRunID == uuid.Nil || len(input.Cards) == 0 || len(input.Cards) > 100 {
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
	target, err := canvasTargetScope(ctx, b.db, grant.Scope)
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
		if _, err := episodeDefinitions(ctx, b.db, grant.Scope, *input.Source, false); err != nil {
			return domain.CallReceipt{}, err
		}
		sessionKey = uuid.NewSHA1(grant.Scope.ActorID, []byte("episode-storyboard:"+domain.ContentHash(input.Source)))
	}
	command := uuid.NewSHA1(sessionKey, []byte("canvas:append-drafts"))
	store := canvasStore(b.db)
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
	var prepared canvas.PreparedYjsCommands
	if !accepted {
		prepared, err = canvas.NewYjsService(store, b.canvasRuntime).PrepareCommands(ctx, actor, id, canvas.YjsCommandInput{
			CommandID: command, SessionID: sessionKey, ExpectedRevision: int64(state.Document.Revision), ExpectedCommitSeq: &state.CommitSeq,
			Operations: draftCardOperations(input.Cards, state.CommandDocument.Nodes, command),
		})
		if err != nil {
			return domain.CallReceipt{}, businessError(err)
		}
	}
	receipt, err := b.Store.ExecuteAtomicTool(ctx, appendCanvasDraftsTool, in, func(tx *gorm.DB, s domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		current, err := canvasTargetScope(ctx, tx, s)
		if err != nil {
			return domain.CallResult{}, err
		}
		actor := app.Principal(current)
		txStore := canvasStore(tx)
		accepted, err := txStore.HasAcceptedYjsCommand(ctx, actor.ID, id, sessionKey, command)
		if err != nil {
			return domain.CallResult{}, err
		}
		delivery := draftDelivery{Status: "reused", CanvasID: id, CommandID: command}
		if accepted {
			// An earlier retry may own the original delivery. Its receipt survives edits or deletion.
			var previous struct{ Body string }
			if err := tx.Raw(`SELECT result::text AS body FROM agent_business.call_receipt
				WHERE name='canvas_append_drafts' AND result->>'command_id'=? AND result->>'canvas_id'=? AND result->>'status'='written' LIMIT 1`,
				command.String(), id.String()).Scan(&previous).Error; err != nil {
				return domain.CallResult{}, err
			}
			if previous.Body != "" {
				if err := json.Unmarshal([]byte(previous.Body), &delivery); err != nil {
					return domain.CallResult{}, err
				}
				delivery.Status = "reused"
			}
		} else {
			result, err := canvas.NewYjsService(txStore, b.canvasRuntime).CommitCommands(ctx, actor, prepared)
			if err != nil {
				return domain.CallResult{}, businessError(err)
			}
			if result.Status != canvas.YjsReceiptStatusAccepted {
				return domain.CallResult{}, errors.Join(domain.ErrConflict, canvas.ErrYjsContention)
			}
			if input.Source != nil && input.Source.EpisodeID != nil {
				if _, e := episodeDefinitions(ctx, tx, s, *input.Source, true); e != nil {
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

func draftNodeID(command uuid.UUID, position int) uuid.UUID {
	return uuid.NewSHA1(command, []byte(strconv.Itoa(position)))
}

func draftCardOperations(cards []draftCard, existing []canvasdomain.Node, command uuid.UUID) []canvasdomain.Operation {
	const width, height, gap = 380.0, 240.0, 32.0
	x := 80.0
	for _, node := range existing {
		right := node.X + width
		if node.Width != nil {
			right = node.X + *node.Width
		}
		x = math.Max(x, right+gap)
	}
	operations := make([]canvasdomain.Operation, 0, len(cards))
	for index, card := range cards {
		w, h := width, height
		text := strings.TrimSpace(card.Text)
		if card.Kind == "shot" {
			text = shotCardText(text)
		}
		operations = append(operations, canvasdomain.Operation{
			Type: canvasdomain.OperationCreateNode,
			Node: &canvasdomain.Node{
				ID:       draftNodeID(command, index),
				Title:    draftCardLabels[card.Kind] + " · " + strings.TrimSpace(card.Title),
				NodeType: canvasdomain.NodeTypeText, NodeAction: canvasdomain.NodeActionResource,
				X: x + float64(index%3)*(width+gap), Y: 80 + float64(index/3)*(height+gap), Width: &w, Height: &h,
				Config: canvasdomain.NodeConfig{Text: &text},
			},
		})
	}
	return operations
}
