package agent

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	project "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

const packagingPrefix = "product-image-"

// The visible clip and its generator use the ordinary project media reference.
// Only the middle card is coupled to a packaging version.
func bindPackaging(ops []graph.Operation, brief project.ProductBrief) error {
	if len(ops) != 3 || ops[1].Node == nil || ops[1].Node.Config.Text == nil {
		return domain.ErrInvalid
	}
	draft := prompt.NewTextDraft(*ops[1].Node.Config.Text)
	ref := packagingReference(brief, 0, 1)
	draft.References = append(draft.References, ref)
	draft.LabelState.HighWater["image"]++
	draft.LabelState.Allocations[ref.ID] = prompt.LabelAllocation{LabelKind: "image", Ordinal: draft.LabelState.HighWater["image"]}
	draft.Document.Content = append(draft.Document.Content, prompt.Paragraph{Type: "paragraph", Content: []prompt.Inline{{Type: "text", Text: packagingLine(brief)}, {Type: "reference", Attrs: &prompt.ReferenceAttrs{ReferenceID: ref.ID}}}})
	if draft.Validate() != nil {
		return domain.ErrInvalid
	}
	ops[1].Node.Config = graph.NodeConfig{Composer: &draft, Format: "tiptap", FormatVersion: 1}
	return nil
}
func packagingLine(b project.ProductBrief) string {
	return "包装参考 · " + b.SKU + " · " + b.Packaging + " · " + b.BrandColor + " "
}
func packagingReference(b project.ProductBrief, order int, generation int64) prompt.Reference {
	return prompt.Reference{ID: packagingPrefix + b.ID.String(), Source: prompt.ReferenceSource{Kind: "media", SourceID: b.ImageID.String(), SourceVersion: strconv.FormatInt(b.ImageRevision, 10)}, BindingGeneration: generation, MediaKind: "image", Role: "reference_image", Order: order}
}
func readPackaging(d *prompt.Draft) (prompt.Reference, uuid.UUID, error) {
	if d == nil || d.Validate() != nil {
		return prompt.Reference{}, uuid.Nil, domain.ErrConflict
	}
	var found prompt.Reference
	var id uuid.UUID
	for _, r := range d.References {
		if !strings.HasPrefix(r.ID, packagingPrefix) {
			continue
		}
		pin, err := uuid.Parse(strings.TrimPrefix(r.ID, packagingPrefix))
		if err != nil || pin == uuid.Nil || id != uuid.Nil {
			return found, uuid.Nil, domain.ErrConflict
		}
		found = r
		id = pin
	}
	if id == uuid.Nil {
		return found, id, domain.ErrConflict
	}
	return found, id, nil
}
func matchPackaging(d *prompt.Draft, brief project.ProductBrief) error {
	ref, id, err := readPackaging(d)
	if err != nil || id != brief.ID || domain.ContentHash(ref) != domain.ContentHash(packagingReference(brief, ref.Order, ref.BindingGeneration)) {
		return domain.ErrConflict
	}
	for _, p := range d.Document.Content {
		for _, part := range p.Content {
			if part.Type == "reference" && part.Attrs != nil && part.Attrs.ReferenceID == ref.ID {
				return nil
			}
		}
	}
	return domain.ErrConflict
}

func sameProduct(a, b project.ProductBrief) bool {
	return a.SKU == b.SKU && a.Name == b.Name && slices.Equal(a.ApprovedClaims, b.ApprovedClaims)
}

func loadApprovedProduct(ctx context.Context, db *gorm.DB, s domain.Scope, original, current uuid.UUID, locked bool) (project.ProductBrief, error) {
	var result project.ProductBrief
	check := func(tx *gorm.DB) error {
		base, err := liveProduct(ctx, tx, s, original)
		if err != nil {
			return err
		}
		result = base
		if original == current {
			return nil
		}
		result, err = liveProduct(ctx, tx, s, current)
		if err != nil {
			return err
		}
		if !sameProduct(base, result) {
			return domain.ErrConflict
		}
		return nil
	}
	var err error
	if locked {
		err = check(db)
	} else {
		err = db.WithContext(ctx).Transaction(check)
	}
	return result, err
}
func verifyPackaging(ctx context.Context, db *gorm.DB, s domain.Scope, delivery draftDelivery, nodes map[uuid.UUID]graph.Node, lock bool) (project.ProductBrief, error) {
	if delivery.BriefID == nil || len(delivery.Nodes) != 3 {
		return project.ProductBrief{}, domain.ErrNotFound
	}
	item := delivery.Nodes[1]
	source := nodes[item.NodeID].Config.Composer
	_, pin, err := readPackaging(source)
	if err != nil {
		return project.ProductBrief{}, err
	}
	current, err := loadApprovedProduct(ctx, db, s, *delivery.BriefID, pin, lock)
	if err != nil {
		return current, err
	}
	if err = matchPackaging(source, current); err != nil {
		return current, err
	}
	_, id := shotVideoIDs(item.NodeID)
	if v, exists := nodes[id]; exists {
		if v.NodeType != graph.NodeTypeVideo || v.Config.Draft == nil {
			return current, domain.ErrConflict
		}
		if err = matchPackaging(v.Config.Draft.Composer, current); err != nil {
			return current, err
		}
	}
	return current, nil
}
