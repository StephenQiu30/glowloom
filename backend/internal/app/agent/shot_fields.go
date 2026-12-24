package agent

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// A shot draft keeps its identity when nodes are rearranged and when proposal calls replay.
func draftShotID(node uuid.UUID) uuid.UUID { return uuid.NewSHA1(node, []byte("canvas:shot-draft")) }

var shotFieldLabels = map[string]string{
	"framing": "景别", "dialogue": "对白", "description": "画面描述", "image_prompt": "首帧提示词", "video_prompt": "视频提示词",
}

func shotCardText(text string) string {
	for _, field := range []string{"framing", "dialogue"} {
		label := shotFieldLabels[field]
		found := false
		for _, line := range strings.Split(text, "\n") {
			if strings.HasPrefix(line, label+"：") || strings.HasPrefix(line, label+":") {
				found = true
				break
			}
		}
		if !found {
			text += "\n" + label + "：待补充"
		}
	}
	return text
}

func validShotField(value string) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= 500 && !strings.ContainsAny(value, "\r\n\x00")
}

// Only a separately labelled plain-text line can be replaced. Preserve every
// other paragraph, inline mark, reference, and piece of composer metadata.
func shotFieldValue(config canvasdomain.NodeConfig, field string, replacement *string) (before string, expected, next json.RawMessage, err error) {
	label, ok := shotFieldLabels[field]
	if !ok || replacement != nil && !validShotField(*replacement) {
		err = domain.ErrInvalid
		return
	}
	body, e := json.Marshal(config)
	if e != nil {
		err = e
		return
	}
	var all map[string]any
	if e = json.Unmarshal(body, &all); e != nil {
		err = e
		return
	}
	group := map[string]any{}
	for _, key := range []string{"text", "format", "format_version", "rich_text", "composer"} {
		if value, ok := all[key]; ok {
			group[key] = value
		}
	}
	if group["format"] == nil && group["text"] != nil {
		group["format"] = "plain"
		group["format_version"] = 1
	}
	expected, e = json.Marshal(group)
	if e != nil {
		err = e
		return
	}
	rewrite := func(value string) (string, string, int) {
		lines := strings.Split(value, "\n")
		matches := 0
		original := ""
		for i, line := range lines {
			for _, separator := range []string{"：", ":"} {
				prefix := label + separator
				if strings.HasPrefix(line, prefix) {
					matches++
					original = strings.TrimPrefix(line, prefix)
					if replacement != nil {
						lines[i] = prefix + *replacement
					}
					break
				}
			}
		}
		return strings.Join(lines, "\n"), original, matches
	}
	if value, ok := group["text"].(string); ok && group["rich_text"] == nil {
		changed, original, count := rewrite(value)
		if count != 1 {
			err = domain.ErrConflict
			return
		}
		group["text"] = changed
		before = original
	} else {
		rich, _ := group["rich_text"].(map[string]any)
		composer, _ := group["composer"].(map[string]any)
		for i, doc := range []any{rich["content"], composer["document"]} {
			root, _ := doc.(map[string]any)
			blocks, _ := root["content"].([]any)
			count := 0
			original := ""
			for _, raw := range blocks {
				block, _ := raw.(map[string]any)
				parts, _ := block["content"].([]any)
				if block["type"] != "paragraph" {
					continue
				}
				// A field with inline formatting or mentions can be reviewed, but requires
				// a manual edit if replacing it could erase part of its structure.
				var line strings.Builder
				for _, part := range parts {
					obj, _ := part.(map[string]any)
					value, _ := obj["text"].(string)
					line.WriteString(value)
				}
				changed, value, n := rewrite(line.String())
				if n == 0 {
					continue
				}
				if len(parts) != 1 || n != 1 {
					err = domain.ErrConflict
					return
				}
				leaf, _ := parts[0].(map[string]any)
				if leaf["type"] != "text" {
					err = domain.ErrConflict
					return
				}
				original = value
				count++
				if replacement != nil {
					leaf["text"] = changed
				}
			}
			if count != 1 || i == 1 && original != before {
				err = domain.ErrConflict
				return
			}
			before = original
		}
	}
	if !validShotField(before) {
		err = domain.ErrConflict
		return
	}
	next, err = json.Marshal(group)
	return
}

func shotFieldChange(node canvasdomain.Node, field, original, after string) (canvasdomain.Operation, error) {
	current, expected, next, err := shotFieldValue(node.Config, field, &after)
	if err != nil {
		return canvasdomain.Operation{}, err
	}
	if current != original {
		return canvasdomain.Operation{}, domain.ErrConflict
	}
	yes := true
	return canvasdomain.Operation{Type: "set", NodeID: node.ID, Path: []string{"config", "text_content"}, ExpectedExists: &yes, Expected: expected, Value: next}, nil
}

func readDraftShots(tx *gorm.DB, canvasID uuid.UUID, nodes []uuid.UUID) (map[uuid.UUID]bool, error) {
	var rows []struct{ ID uuid.UUID }
	err := tx.Table("agent_business.call_receipt AS r").
		Distinct("(card->>'node_id')::uuid AS id").
		Joins("CROSS JOIN LATERAL jsonb_array_elements(r.result->'nodes') AS card").
		Where("r.name = ? AND r.result->>'status' = ? AND r.result->>'canvas_id' = ? AND card->>'kind' = ? AND (card->>'node_id')::uuid IN ?",
			"canvas_append_drafts", "written", canvasID.String(), "shot", nodes).
		Scan(&rows).Error
	shots := map[uuid.UUID]bool{}
	for _, row := range rows {
		shots[row.ID] = true
	}
	return shots, err
}

type shotFieldInput struct {
	CanvasID uuid.UUID `json:"canvas_id"`
	NodeID   uuid.UUID `json:"node_id"`
	ShotID   uuid.UUID `json:"shot_id"`
	Field    string    `json:"field"`
	Before   string    `json:"before"`
	After    string    `json:"after"`
}

func (b *Boundary) proposeShotField(ctx context.Context, tx *gorm.DB, scope domain.Scope, id uuid.UUID, raw json.RawMessage) (any, error) {
	var p shotFieldInput
	if err := decode(raw, &p); err != nil {
		return nil, err
	}
	if scope.CanvasID == nil || *scope.CanvasID != p.CanvasID || p.NodeID == uuid.Nil || p.ShotID != draftShotID(p.NodeID) || shotFieldLabels[p.Field] == "" || !validShotField(p.Before) || !validShotField(p.After) || p.Before == p.After {
		return nil, domain.ErrInvalid
	}
	shots, err := readDraftShots(tx, p.CanvasID, []uuid.UUID{p.NodeID})
	if err != nil {
		return nil, err
	}
	if !shots[p.NodeID] {
		return nil, domain.ErrNotFound
	}
	state, err := b.production(tx).LoadYjs(ctx, app.Principal(scope), p.CanvasID)
	if err != nil {
		return nil, err
	}
	if state.Document.ProjectID != scope.ProjectID {
		return nil, domain.ErrNotFound
	}
	for _, node := range state.CommandDocument.Nodes {
		if node.ID == p.NodeID {
			if _, err := shotFieldChange(node, p.Field, p.Before, p.After); err != nil {
				return nil, err
			}
			linked, err := b.promptTarget(ctx, tx, scope, state.CommandDocument, p)
			if err != nil {
				return nil, err
			}
			return shotProposal{ID: id, ShotField: p, Status: "pending", Linked: linked}, nil
		}
	}
	return nil, domain.ErrNotFound
}

type shotProposal struct {
	Linked    *shotPromptTarget `json:"linked,omitempty"`
	ID        uuid.UUID         `json:"id"`
	ShotField shotFieldInput    `json:"change"`
	Status    string            `json:"status"`
}
