package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	project "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

type packageChange struct{ before, after project.ProductBrief }

func (p packageChange) text(value string) string {
	return strings.NewReplacer(packagingLine(p.before), packagingLine(p.after), p.before.Packaging, p.after.Packaging, p.before.BrandColor, p.after.BrandColor).Replace(value)
}

// Update only the registered image and its packaging description. The other
// reference allocations, user edits and model parameters remain untouched.
func (p packageChange) draft(d *prompt.Draft) error {
	ref, _, err := readPackaging(d)
	if err != nil {
		return err
	}
	if err = matchPackaging(d, p.before); err != nil {
		return err
	}
	next := packagingReference(p.after, ref.Order, ref.BindingGeneration+1)
	d.References[ref.Order] = next
	if _, exists := d.LabelState.Allocations[next.ID]; !exists {
		d.LabelState.HighWater["image"]++
		d.LabelState.Allocations[next.ID] = prompt.LabelAllocation{LabelKind: "image", Ordinal: d.LabelState.HighWater["image"]}
	}
	for _, line := range d.Document.Content {
		for i := range line.Content {
			part := &line.Content[i]
			if part.Type == "text" {
				part.Text = p.text(part.Text)
			}
			if part.Type == "reference" && part.Attrs != nil && part.Attrs.ReferenceID == ref.ID {
				part.Attrs.ReferenceID = next.ID
			}
		}
	}
	return matchPackaging(d, p.after)
}

func (p packageChange) rich(node map[string]any) {
	if node["type"] == "text" {
		if value, ok := node["text"].(string); ok {
			node["text"] = p.text(value)
		}
	}
	if node["type"] == "reference" {
		attrs, _ := node["attrs"].(map[string]any)
		if attrs["referenceId"] == packagingPrefix+p.before.ID.String() {
			attrs["referenceId"] = packagingPrefix + p.after.ID.String()
		}
	}
	switch parts := node["content"].(type) {
	case map[string]any:
		p.rich(parts)
	case []any:
		for _, part := range parts {
			child, _ := part.(map[string]any)
			p.rich(child)
		}
	}
}
func (p packageChange) operation(node graph.Node) (graph.Operation, error) {
	old := graph.NodeConfig{}
	field := "text_content"
	if node.NodeType == graph.NodeTypeText {
		old.Composer, old.Format, old.FormatVersion, old.RichText = node.Config.Composer, node.Config.Format, node.Config.FormatVersion, node.Config.RichText
	} else {
		field = "draft"
		old.Draft = node.Config.Draft
	}
	raw, err := json.Marshal(old)
	if err != nil {
		return graph.Operation{}, err
	}
	var next graph.NodeConfig
	if err = json.Unmarshal(raw, &next); err != nil {
		return graph.Operation{}, err
	}
	draft := next.Composer
	if next.Draft != nil {
		draft = next.Draft.Composer
	}
	if err = p.draft(draft); err != nil {
		return graph.Operation{}, err
	}
	if len(next.RichText) > 0 {
		var doc map[string]any
		if json.Unmarshal(next.RichText, &doc) != nil {
			return graph.Operation{}, domain.ErrConflict
		}
		p.rich(doc)
		next.RichText, err = json.Marshal(doc)
		if err != nil {
			return graph.Operation{}, err
		}
	}
	return productFieldChange(node.ID, field, old, next)
}

// ChangePackaging replaces the approved middle-shot input with a live version.
func (b *Boundary) ChangePackaging(ctx context.Context, a domain.Authority, in app.PackagingChoice) (app.SceneTimeline, error) {
	var empty app.SceneTimeline
	if in.BriefID == uuid.Nil || in.PreviousBriefID == uuid.Nil || in.PreviousBriefID == in.BriefID || len(in.ShotDigest) != 64 {
		return empty, domain.ErrInvalid
	}
	s, original, err := b.productScene(ctx, a)
	if err != nil {
		return empty, err
	}
	if original.Nodes[1].NodeID != in.NodeID {
		return empty, domain.ErrInvalid
	}
	actor := app.Principal(s)
	id := original.CanvasID
	store := b.production(b.db)
	command := uuid.NewSHA1(original.CommandID, []byte("packaging:"+domain.ContentHash(in)))
	accepted, err := store.HasAcceptedYjsCommand(ctx, actor.ID, id, original.CommandID, command)
	if err != nil {
		return empty, err
	}
	state, err := store.LoadYjs(ctx, actor, id)
	if err != nil {
		return empty, businessError(err)
	}
	if !state.Document.Permissions.Write || state.Document.ProjectID != s.ProjectID {
		return empty, domain.ErrNotFound
	}
	nodes := productNodes(state.CommandDocument.Nodes)
	before, err := verifyPackaging(ctx, b.db, s, original, nodes, false)
	if err != nil {
		return empty, err
	}
	if accepted && before.ID == in.BriefID {
		return b.SceneTimeline(ctx, a, "")
	}
	card := nodes[in.NodeID]
	if accepted || before.ID != in.PreviousBriefID || episodeShotDigest(original.CommandID, card) != in.ShotDigest {
		return empty, domain.ErrConflict
	}
	after, err := loadApprovedProduct(ctx, b.db, s, *original.BriefID, in.BriefID, false)
	if err != nil {
		return empty, err
	}
	if before.ImageID == after.ImageID && before.ImageRevision == after.ImageRevision {
		return empty, domain.ErrConflict
	}
	change := packageChange{before: before, after: after}
	op, err := change.operation(card)
	if err != nil {
		return empty, err
	}
	ops := []graph.Operation{op}
	videoCommand, videoID := shotVideoIDs(in.NodeID)
	if video, exists := nodes[videoID]; exists {
		prepared, err := store.HasAcceptedYjsCommand(ctx, actor.ID, id, original.CommandID, videoCommand)
		if err != nil {
			return empty, err
		}
		if !prepared {
			return empty, domain.ErrConflict
		}
		op, err := change.operation(video)
		if err != nil {
			return empty, err
		}
		ops = append(ops, op)
	}
	prepared, err := store.PrepareCommands(ctx, actor, id, canvas.YjsCommandInput{CommandID: command, SessionID: original.CommandID, ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq, Operations: ops})
	if err != nil {
		return empty, businessError(err)
	}
	err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, e := verifyPackaging(ctx, tx, s, original, nodes, true); e != nil {
			return e
		}
		if _, e := loadApprovedProduct(ctx, tx, s, *original.BriefID, in.BriefID, true); e != nil {
			return e
		}
		result, e := b.production(tx).CommitCommands(ctx, actor, prepared)
		if e != nil {
			return e
		}
		if result.Status != canvas.YjsReceiptStatusAccepted || result.UpdateID != command || int64(result.ContentRevision) <= state.CommandDocument.Revision {
			return domain.ErrConflict
		}
		return nil
	})
	if err != nil {
		return empty, businessError(err)
	}
	if b.canvasNotify != nil {
		b.canvasNotify(id)
	}
	return b.SceneTimeline(ctx, a, "")
}
