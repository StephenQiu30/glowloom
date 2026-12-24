package agent

import (
	"context"
	"encoding/json"
	"reflect"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// Only an explicitly proposed prompt field can update an associated draft.
// A later draft, even one that matches the old words, is never added at adoption.
type shotPromptTarget struct {
	NodeID   uuid.UUID `json:"node_id"`
	Revision int64     `json:"input_revision,string"`
}

func shotPromptNode(doc graph.Document, p shotFieldInput) (graph.Node, bool) {
	var kind string
	switch p.Field {
	case "image_prompt":
		kind = graph.NodeTypeImage
	case "video_prompt":
		kind = graph.NodeTypeVideo
	default:
		return graph.Node{}, false
	}
	_, id := shotMediaIDs(p.NodeID, kind)
	for _, n := range doc.Nodes {
		if n.ID != id || n.NodeType != kind || n.NodeAction != graph.NodeActionResource || n.RefID != nil || n.LastOperationID != nil || n.InputRevision <= 0 {
			continue
		}
		editor, d := n.Config.Editor, n.Config.Draft
		if editor == nil || editor.Parameters == nil || editor.Parameters.Mode != "GENERATE" || d == nil || d.Composer == nil || len(d.Composer.References) != 0 {
			continue
		}
		var shot uuid.UUID
		if json.Unmarshal(editor.Parameters.Values["shotDraftId"], &shot) != nil || shot != p.ShotID || !shotDraftLink(doc.Edges, p.NodeID, id) {
			continue
		}
		if reflect.DeepEqual(d.Composer.Document, prompt.NewTextDraft(p.Before).Document) {
			return n, true
		}
	}
	return graph.Node{}, false
}

func (b *Boundary) promptTarget(ctx context.Context, tx *gorm.DB, scope domain.Scope, doc graph.Document, p shotFieldInput) (*shotPromptTarget, error) {
	n, ok := shotPromptNode(doc, p)
	if !ok {
		return nil, nil
	}
	var original struct{ CommandID uuid.UUID }
	res := tx.Table("agent_business.call_receipt AS r").
		Select("(r.result->>'command_id')::uuid AS command_id").
		Where("r.name = ? AND r.status = ? AND r.result->>'status' = ? AND r.result->>'canvas_id' = ? AND r.result->'nodes' @> jsonb_build_array(jsonb_build_object('kind', 'shot', 'node_id', ?::text))",
			"canvas_append_drafts", "completed", "written", p.CanvasID.String(), p.NodeID.String()).
		Limit(1).
		Scan(&original)
	if res.Error != nil || res.RowsAffected != 1 {
		return nil, res.Error
	}
	cmd, _ := shotMediaIDs(p.NodeID, n.NodeType)
	ok, err := b.production(tx).HasAcceptedYjsCommand(ctx, scope.ActorID, p.CanvasID, original.CommandID, cmd)
	if err != nil || !ok {
		return nil, err
	}
	return &shotPromptTarget{NodeID: n.ID, Revision: n.InputRevision}, nil
}

func shotPromptChange(doc graph.Document, p shotFieldInput, target *shotPromptTarget) (graph.Operation, error) {
	n, ok := shotPromptNode(doc, p)
	if !ok || n.ID != target.NodeID || n.InputRevision != target.Revision {
		return graph.Operation{}, domain.ErrConflict
	}
	d := *n.Config.Draft
	composer := *d.Composer
	expected, err := json.Marshal(map[string]any{"draft": d})
	if err != nil {
		return graph.Operation{}, err
	}
	composer.Document = prompt.NewTextDraft(p.After).Document
	d.Composer = &composer
	next, err := json.Marshal(map[string]any{"draft": d})
	if err != nil {
		return graph.Operation{}, err
	}
	present := true
	return graph.Operation{Type: "set", NodeID: n.ID, Path: []string{"config", "draft"}, ExpectedExists: &present, Expected: expected, Value: next}, nil
}
