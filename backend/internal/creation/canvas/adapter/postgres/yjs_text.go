package postgres

import (
	"context"
	"reflect"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// A text version never carries layout, identity, bindings or authorizations.
// Edits to the same node collapse only across matching version pairs.
type textVersion struct {
	ID            uuid.UUID         `json:"id"`
	BeforeContent int64             `json:"before_content"`
	BeforeInput   int64             `json:"before_input"`
	Content       int64             `json:"content"`
	Input         int64             `json:"input"`
	Config        domain.NodeConfig `json:"config"`
}

func simpleTextConfig(c domain.NodeConfig) bool {
	fields := domain.NodeConfig{Text: c.Text, RichText: c.RichText, Format: c.Format, FormatVersion: c.FormatVersion, Composer: c.Composer, Editor: c.Editor, Draft: c.Draft}
	if c.IsOpaque() || !reflect.DeepEqual(c, fields) ||
		(c.Composer != nil && (len(c.Composer.References) > 0 || c.Composer.CinemaKit != nil)) ||
		(c.Draft != nil && (c.Draft.Composer == nil || len(c.Draft.Composer.References) > 0 || c.Draft.Composer.CinemaKit != nil)) {
		return false
	}
	e := c.Editor
	return e == nil || (e.SchemaVersion == 1 && len(e.Files) == 0 && len(e.Document) == 0 &&
		(len(e.Metadata) == 0 || (len(e.Metadata) == 1 && string(e.Metadata["freeResize"]) == "true")) &&
		(e.Parameters == nil || reflect.DeepEqual(e.Parameters, &domain.EditorParameters{Mode: "MANUAL"})))
}

func independentText(n domain.Node) bool {
	return n.NodeType == domain.NodeTypeText && n.NodeAction == domain.NodeActionResource &&
		n.RefID == nil && n.RefType == "" && n.LastOperationID == nil && n.ParentID == nil && simpleTextConfig(n.Config)
}

func (v textVersion) valid() bool {
	return v.ID != uuid.Nil && v.BeforeContent >= 0 && v.Content > v.BeforeContent && v.BeforeInput >= 0 &&
		v.Input >= v.BeforeInput && simpleTextConfig(v.Config)
}

func (v textVersion) apply(n *domain.Node) bool {
	if n == nil || n.ID != v.ID || !independentText(*n) || !v.valid() ||
		n.ContentVersion != v.BeforeContent || n.InputRevision != v.BeforeInput {
		return false
	}
	n.Config, n.ContentVersion, n.InputRevision = v.Config, v.Content, v.Input
	return true
}

type textWindow struct {
	indices map[uuid.UUID]int
	changes []textVersion
}

func (w *textWindow) merge(items []textVersion) bool {
	if len(items) == 0 {
		return true
	}
	if w.indices == nil {
		w.indices = make(map[uuid.UUID]int)
	}
	seen := make(map[uuid.UUID]bool, len(items))
	for _, item := range items {
		if seen[item.ID] || !item.valid() {
			return false
		}
		seen[item.ID] = true
		if i, ok := w.indices[item.ID]; ok {
			last := w.changes[i]
			if last.Content != item.BeforeContent || last.Input != item.BeforeInput {
				return false
			}
			item.BeforeContent, item.BeforeInput = last.BeforeContent, last.BeforeInput
			w.changes[i] = item
		} else {
			w.indices[item.ID] = len(w.changes)
			w.changes = append(w.changes, item)
		}
	}
	return len(w.changes) <= domain.MaxNodes
}

// Preserve every field outside the actual transaction, notably legacy plain
// text during a draft change and the versioned input during a body change.
func textProjection(doc domain.Document, change *application.TextEdit) (application.YjsProjection, error) {
	invalid := application.ErrYjsContention
	if len(doc.Nodes) != 1 || doc.Nodes[0].ID != change.ID || !independentText(doc.Nodes[0]) || change.Groups == nil {
		return application.YjsProjection{}, invalid
	}
	next := application.Snapshot(doc)
	config := &next.Nodes[0].Config
	c := change.Config
	switch change.Kind {
	case "draft":
		if c.Draft == nil || !reflect.DeepEqual(c, domain.NodeConfig{Editor: c.Editor, Draft: c.Draft}) {
			return application.YjsProjection{}, invalid
		}
		config.Draft, config.Editor = c.Draft, c.Editor
	case "body":
		if c.Format != "tiptap" || c.FormatVersion != 1 || len(c.RichText) == 0 || c.Composer == nil ||
			!reflect.DeepEqual(c, domain.NodeConfig{Composer: c.Composer, RichText: c.RichText, Format: c.Format, FormatVersion: c.FormatVersion}) {
			return application.YjsProjection{}, invalid
		}
		config.Text, config.Composer, config.RichText, config.Format, config.FormatVersion = nil, c.Composer, c.RichText, c.Format, c.FormatVersion
	default:
		return application.YjsProjection{}, invalid
	}
	if !simpleTextConfig(*config) {
		return application.YjsProjection{}, invalid
	}
	plan, err := application.EvaluateYjsProjection(doc, next)
	if err != nil || len(plan.Operations) == 0 || len(plan.Outcome.Document.Nodes) != 1 {
		return application.YjsProjection{}, invalid
	}
	return plan, nil
}

// Run the same authorization, domain operations, input recording, audit and
// outbox as a full admission. Any unsupported shape rolls back the transaction.
func (s *Store) writeTextEdit(ctx context.Context, tx *gorm.DB, a identity.Principal, doc domain.Document, input application.YjsUpdate, b application.PositionBase, c *application.TextEdit) (domain.Document, []textVersion, error) {
	plan, err := textProjection(doc, c)
	if err != nil {
		return doc, nil, err
	}
	plan.TotalNodes = b.NodeCount()
	if plan.TotalNodes < 1 || plan.TotalNodes > domain.MaxNodes {
		return doc, nil, application.ErrYjsContention
	}
	revision, err := s.persistYjsProjection(ctx, tx, a, doc, input, plan, false)
	if err != nil {
		if projectionBusinessCode(err) != "" {
			return doc, nil, application.ErrYjsContention
		}
		return doc, nil, err
	}
	updated := doc
	updated.Revision = revision
	updated.OperationVersion = application.OperationVersion
	updated.Nodes = nil
	if err = loadPositionNodes(tx, &updated, []uuid.UUID{c.ID}, false); err != nil {
		return doc, nil, err
	}
	if revision != doc.Revision+1 || len(updated.Nodes) != 1 || !independentText(updated.Nodes[0]) {
		return doc, nil, application.ErrYjsContention
	}
	prev, next := doc.Nodes[0], updated.Nodes[0]
	version := textVersion{ID: c.ID, BeforeContent: prev.ContentVersion, BeforeInput: prev.InputRevision, Content: next.ContentVersion, Input: next.InputRevision, Config: next.Config}
	if !version.valid() || version.Content != prev.ContentVersion+1 {
		return doc, nil, application.ErrYjsContention
	}
	return updated, []textVersion{version}, nil
}
