package bible

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	bibleapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	bibledomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

type libraryRoleCanvas struct {
	store   *pgcanvas.Store
	service *canvasapp.YjsService
}

// NewLibraryRoleCanvas binds Bible role changes to the owning Canvas transaction.
func NewLibraryRoleCanvas(tx *gorm.DB, media pgcanvas.MediaReaderFactory, runtime canvasapp.YjsRuntime) bibleapp.LibraryRoleCanvas {
	store := pgcanvas.NewScopedStore(tx, media, mediawire.NewCanvasProjectAccess).
		WithDraftSources(promptwire.DraftSources(subjectwire.NewPromptSources))
	return libraryRoleCanvas{store: store, service: canvasapp.NewYjsService(store, runtime)}
}

func (a libraryRoleCanvas) CreateRoleNode(ctx context.Context, actor bibleapp.Actor, project, key uuid.UUID, input bibleapp.LibraryRoleInput, version bibledomain.Version) error {
	subject := &canvasdomain.SubjectConfig{Version: 1, SubjectID: input.SubjectID, VersionID: input.SubjectVersionID}
	for _, look := range version.Character.Looks {
		if !look.Default {
			continue
		}
		for _, ref := range look.References {
			if ref.Role == bibledomain.RolePrimary {
				image := ref.Media
				subject.Local = &canvasdomain.SubjectLocal{
					Primary:    &canvasdomain.SubjectMedia{AssetID: image.AssetID, AssetRevision: image.Revision, Kind: image.Kind},
					References: []canvasdomain.SubjectMedia{},
				}
				break
			}
		}
		break
	}
	return a.change(ctx, actor, project, input.CanvasID, key, func(doc canvasdomain.Document) canvasdomain.Operation {
		size := 352.0
		node := &canvasdomain.Node{
			Width: &size, Height: &size,
			ID: version.EntryID, Title: version.Character.Name,
			NodeType: canvasdomain.NodeTypeSubject, NodeAction: canvasdomain.NodeActionResource,
			Config: canvasdomain.NodeConfig{Subject: subject},
		}
		for _, existing := range doc.Nodes {
			width := size
			if existing.Width != nil {
				width = *existing.Width
			}
			node.X = max(node.X, existing.X+width+32)
		}
		return canvasdomain.Operation{Type: canvasdomain.OperationCreateNode, Node: node}
	})
}

func (a libraryRoleCanvas) EnsureRoleNode(ctx context.Context, actor bibleapp.Actor, project, key uuid.UUID, input bibleapp.LibraryRoleInput, version bibledomain.Version) (uuid.UUID, error) {
	documents, err := a.store.RoleDocuments(ctx, project, version.EntryID)
	if err != nil {
		return uuid.Nil, err
	}
	if len(documents) > 0 {
		return documents[0], nil
	}
	if err := a.CreateRoleNode(ctx, actor, project, key, input, version); err != nil {
		return uuid.Nil, err
	}
	return input.CanvasID, nil
}

func (a libraryRoleCanvas) DeleteRoleNodes(ctx context.Context, actor bibleapp.Actor, project, node, key uuid.UUID) ([]uuid.UUID, error) {
	documents, err := a.store.RoleDocuments(ctx, project, node)
	if err != nil {
		return nil, err
	}
	for _, document := range documents {
		err := a.change(ctx, actor, project, document, key, func(canvasdomain.Document) canvasdomain.Operation {
			return canvasdomain.Operation{Type: "delete_node", NodeID: node}
		})
		if err != nil {
			return nil, err
		}
	}
	return documents, nil
}

func (a libraryRoleCanvas) change(ctx context.Context, actor bibleapp.Actor, project, canvasID, key uuid.UUID, operation func(canvasdomain.Document) canvasdomain.Operation) error {
	principal := IdentityActor(actor)
	state, err := a.store.LoadYjs(ctx, principal, canvasID)
	if errors.Is(err, canvasapp.ErrNotFound) {
		return bibleapp.ErrNotFound
	}
	if err != nil {
		return err
	}
	if state.Document.ProjectID != project {
		return bibleapp.ErrNotFound
	}
	prepared, err := a.service.PrepareCommands(ctx, principal, canvasID, canvasapp.YjsCommandInput{
		CommandID: uuid.NewSHA1(key, canvasID[:]), SessionID: actor.SessionID,
		ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq,
		Operations: []canvasdomain.Operation{operation(state.CommandDocument)},
	})
	if errors.Is(err, canvasapp.ErrYjsContention) {
		return bibleapp.ErrConflict
	}
	if err != nil {
		return err
	}
	receipt, err := a.service.CommitCommands(ctx, principal, prepared)
	if err != nil {
		return err
	}
	if receipt.Status != canvasapp.YjsReceiptStatusAccepted {
		return bibleapp.ErrConflict
	}
	return nil
}
