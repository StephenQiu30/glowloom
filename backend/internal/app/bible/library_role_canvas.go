package bible

import (
	"context"
	"errors"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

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
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
)

// RoleCanvasOwner provides the canonical project role graph.
type RoleCanvasOwner interface {
	pgcanvas.ProductionReader
	RoleDocuments(context.Context, uuid.UUID, uuid.UUID) ([]uuid.UUID, error)
	CommitProduction(context.Context, *gorm.DB, identity.Principal, uuid.UUID, canvasapp.YjsCommandInput) (canvasapp.YjsReceipt, error)
}

// IndependentRoleCanvas keeps the current Bible authority and delegates the graph to Canvas.
func IndependentRoleCanvas(tx *gorm.DB, owner RoleCanvasOwner) bibleapp.LibraryRoleCanvas {
	return libraryRoleCanvas{tx: tx, owner: owner}
}

type libraryRoleCanvas struct {
	tx      *gorm.DB
	owner   RoleCanvasOwner
	store   *pgcanvas.Store
	service *canvasapp.YjsService
}

// NewLibraryRoleCanvas binds Bible role changes to the owning Canvas transaction.
func NewLibraryRoleCanvas(tx *gorm.DB, media pgcanvas.MediaReaderFactory, runtime canvasapp.YjsRuntime) bibleapp.LibraryRoleCanvas {
	store := pgcanvas.NewScopedStore(tx, media, mediawire.NewCanvasProjectAccess).
		WithDraftSources(promptwire.DraftSources(subjectwire.NewPromptSources))
	return libraryRoleCanvas{tx: tx, store: store, service: canvasapp.NewYjsService(store, runtime)}
}

func (a libraryRoleCanvas) CreateRoleNode(ctx context.Context, actor bibleapp.Actor, project, key uuid.UUID, input bibleapp.LibraryRoleInput, version bibledomain.Version) error {
	return a.placeAsset(ctx, actor, project, key, input, version)
}

// The library owns identity. Only seed a new canvas-local copy, never overwrite
// subsequent edits or turn a selection into a media generation request.
func librarySubject(input bibleapp.LibraryRoleInput, v bibledomain.Version) *canvasdomain.SubjectConfig {
	subject := &canvasdomain.SubjectConfig{Version: 1, SubjectID: input.SubjectID, VersionID: input.SubjectVersionID}
	local := &canvasdomain.SubjectLocal{References: []canvasdomain.SubjectMedia{}}
	switch {
	case v.Character != nil:
		local.Description = v.Character.Description
		for _, look := range v.Character.Looks {
			if !look.Default {
				continue
			}
			for _, ref := range look.References {
				if ref.Role == bibledomain.RolePrimary {
					image := ref.Media
					local.Primary = &canvasdomain.SubjectMedia{AssetID: image.AssetID, AssetRevision: image.Revision, Kind: image.Kind}
					break
				}
			}
			break
		}
	case v.Location != nil:
		local.Description = v.Location.Description
		if local.Description == "" {
			local.Description = v.Location.Prompt
		}
	case v.Prop != nil:
		local.Description = v.Prop.Description
		if local.Description == "" {
			local.Description = v.Prop.Prompt
		}
	}
	if local.Primary != nil || (local.Description != "" && input.SubjectID == nil) {
		subject.Local = local
	}
	return subject
}

func (a libraryRoleCanvas) placeAsset(ctx context.Context, actor bibleapp.Actor, project, key uuid.UUID, input bibleapp.LibraryRoleInput, version bibledomain.Version) error {
	if version.Name() == "" {
		return bibleapp.ErrConflict
	}
	subject := librarySubject(input, version)

	var node *canvasdomain.Node
	if input.Source == "canvas" && input.SubjectID == nil && (subject.Local == nil || subject.Local.Primary == nil) {
		node = libraryVisual(version)
	}
	if node != nil {
		ratio, err := workspacepg.ReadProjectAspectRatio(ctx, a.tx, project, false)
		if err != nil {
			return err
		}
		var episodes []scriptdomain.Episode
		if version.Character != nil || version.Location != nil {
			episodes, err = scriptpg.AdoptedAssetEpisodes(ctx, a.tx, actor.OrgID, project, version.EntryID)
			if err != nil {
				return err
			}
		}
		style, err := workspacepg.ProjectImageStyle(ctx, a.tx, IdentityActor(actor), project)
		if err != nil {
			return err
		}
		ApplyVisualContext(node.Config, ratio, episodes, style)
	} else {
		w, h := canvasdomain.DefaultNodeSize(canvasdomain.NodeTypeSubject)
		node = &canvasdomain.Node{
			Width: &w, Height: &h, ID: version.EntryID, Title: version.Name(),
			NodeType: canvasdomain.NodeTypeSubject, NodeAction: canvasdomain.NodeActionResource,
			Config: canvasdomain.NodeConfig{Subject: subject},
		}
	}
	return a.change(ctx, actor, project, input.CanvasID, key, func(doc canvasdomain.Document) canvasdomain.Operation {
		node.X, node.Y = canvasdomain.PositionAfterNodes(doc.Nodes)
		return canvasdomain.Operation{Type: canvasdomain.OperationCreateNode, Node: node}
	})
}

func (a libraryRoleCanvas) EnsureAssetNode(ctx context.Context, actor bibleapp.Actor, project, key uuid.UUID, input bibleapp.LibraryRoleInput, version bibledomain.Version) (uuid.UUID, error) {
	documents, err := a.roleDocuments(ctx, project, version.EntryID)
	if err != nil {
		return uuid.Nil, err
	}
	if len(documents) > 0 {
		return documents[0], nil
	}
	if err := a.placeAsset(ctx, actor, project, key, input, version); err != nil {
		return uuid.Nil, err
	}
	return input.CanvasID, nil
}

func (a libraryRoleCanvas) DeleteRoleNodes(ctx context.Context, actor bibleapp.Actor, project, node, key uuid.UUID) ([]uuid.UUID, error) {
	documents, err := a.roleDocuments(ctx, project, node)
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
	var state canvasapp.YjsState
	var err error
	if a.owner != nil {
		state, err = a.owner.ProductionState(ctx, a.tx, principal, canvasID)
	} else {
		state, err = a.store.LoadYjs(ctx, principal, canvasID)
	}
	if errors.Is(err, canvasapp.ErrNotFound) {
		return bibleapp.ErrNotFound
	}
	if err != nil {
		return err
	}
	if state.Document.ProjectID != project {
		return bibleapp.ErrNotFound
	}
	input := canvasapp.YjsCommandInput{
		CommandID: uuid.NewSHA1(key, canvasID[:]), SessionID: actor.SessionID,
		ExpectedRevision: state.CommandDocument.Revision, ExpectedCommitSeq: &state.CommitSeq,
		Operations: []canvasdomain.Operation{operation(state.CommandDocument)},
	}
	var receipt canvasapp.YjsReceipt
	if a.owner != nil {
		receipt, err = a.owner.CommitProduction(ctx, a.tx, principal, canvasID, input)
	} else {
		var prepared canvasapp.PreparedYjsCommands
		prepared, err = a.service.PrepareCommands(ctx, principal, canvasID, input)
		if err == nil {
			receipt, err = a.service.CommitCommands(ctx, principal, prepared)
		}
	}
	if errors.Is(err, canvasapp.ErrYjsContention) {
		return bibleapp.ErrConflict
	}
	if err != nil {
		return err
	}
	if receipt.Status != canvasapp.YjsReceiptStatusAccepted {
		return bibleapp.ErrConflict
	}
	return nil
}

func (a libraryRoleCanvas) roleDocuments(ctx context.Context, project, node uuid.UUID) ([]uuid.UUID, error) {
	if a.owner != nil {
		return a.owner.RoleDocuments(ctx, project, node)
	}
	return a.store.RoleDocuments(ctx, project, node)
}
