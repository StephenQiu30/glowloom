package subject

import (
	"context"
	"strconv"

	"gorm.io/gorm"

	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"

	"github.com/google/uuid"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CanvasInputOwner reads a versioned local subject from its owning document.
type CanvasInputOwner interface {
	SubjectInput(context.Context, uuid.UUID, uuid.UUID, int64) (canvasdomain.Node, error)
}

// IndependentPromptSources binds both subject variants to their respective owners.
func IndependentPromptSources(owner CanvasInputOwner) func(*gorm.DB) prompt.SubjectSources {
	return func(tx *gorm.DB) prompt.SubjectSources { return generationAccess{tx: tx, canvas: owner} }
}

// ResolveCanvasSubject expands only the exact saved local input in the authorized project.
func (g generationAccess) resolvePromptCanvasSubject(ctx context.Context, actor identity.Principal, project uuid.UUID, id, version string) (promptdomain.ReferenceSource, error) {
	out := promptdomain.ReferenceSource{Kind: "canvas_subject", SourceID: id, SourceVersion: version, Media: []promptdomain.SourceMedia{}}
	nodeID, e1 := uuid.Parse(id)
	revision, e2 := strconv.ParseInt(version, 10, 64)
	if e1 != nil || e2 != nil || revision < 1 || strconv.FormatInt(revision, 10) != version {
		return out, promptdomain.ErrReferenceUnavailable
	}
	if _, err := scopewire.ProvideProjectContentAccess(g.tx).Authorize(ctx, actor, project, false); err != nil {
		return out, err
	}
	var node canvasdomain.Node
	var err error
	if g.canvas != nil {
		node, err = g.canvas.SubjectInput(ctx, project, nodeID, revision)
	} else {
		node, err = canvaspg.ReadSubjectInput(ctx, g.tx, project, nodeID, revision)
	}
	if err != nil {
		return out, err
	}
	if err := canvas.ValidateSubjectNodes(ctx, actor, project, []canvasdomain.Node{node}, g); err != nil {
		return out, err
	}
	return canvas.LocalReference(node)
}
