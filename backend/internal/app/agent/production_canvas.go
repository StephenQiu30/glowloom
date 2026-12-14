package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type productionOwner interface {
	ProductionState(context.Context, *gorm.DB, identity.Principal, uuid.UUID) (canvas.YjsState, error)
	ProductionDocuments(context.Context, *gorm.DB, identity.Principal, uuid.UUID) ([]graph.Document, error)
	ProductionAccepted(context.Context, *gorm.DB, uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID) (bool, error)
	CommitProduction(context.Context, *gorm.DB, identity.Principal, uuid.UUID, canvas.YjsCommandInput) (canvas.YjsReceipt, error)
}
type productionCanvas struct {
	tx       *gorm.DB
	bindings CanvasBindingReader
	runtime  canvas.YjsCommandRuntime
}

func (b *Boundary) production(tx *gorm.DB) productionCanvas {
	return productionCanvas{tx, b.canvasBindings, b.canvasRuntime}
}

func (p productionCanvas) LoadYjs(ctx context.Context, actor identity.Principal, id uuid.UUID) (canvas.YjsState, error) {
	if p.bindings == nil {
		return canvasStore(p.tx).LoadYjs(ctx, actor, id)
	}
	owner, ok := p.bindings.(productionOwner)
	if !ok {
		return canvas.YjsState{}, canvas.ErrServiceConflict
	}
	return owner.ProductionState(ctx, p.tx, actor, id)
}
func (p productionCanvas) List(ctx context.Context, actor identity.Principal, project uuid.UUID) ([]graph.Document, error) {
	if p.bindings == nil {
		return canvasService(p.tx).List(ctx, actor, project)
	}
	owner, ok := p.bindings.(productionOwner)
	if !ok {
		return nil, canvas.ErrServiceConflict
	}
	return owner.ProductionDocuments(ctx, p.tx, actor, project)
}
func (p productionCanvas) Get(ctx context.Context, actor identity.Principal, id uuid.UUID) (graph.Document, error) {
	if p.bindings == nil {
		return canvasService(p.tx).Get(ctx, actor, id)
	}
	state, err := p.LoadYjs(ctx, actor, id)
	return state.CommandDocument, err
}
func (p productionCanvas) ReadYjsHead(ctx context.Context, actor identity.Principal, id uuid.UUID) (canvas.YjsHead, error) {
	if p.bindings == nil {
		return canvasStore(p.tx).ReadYjsHead(ctx, actor, id)
	}
	state, err := p.LoadYjs(ctx, actor, id)
	return canvas.YjsHead{Epoch: state.Epoch, Revision: state.Document.Revision, CommitSeq: state.CommitSeq, Writable: state.CommandDocument.Writable}, err
}
func (p productionCanvas) HasAcceptedYjsCommand(ctx context.Context, actor, id, session, cmd uuid.UUID) (bool, error) {
	if p.bindings == nil {
		return canvasStore(p.tx).HasAcceptedYjsCommand(ctx, actor, id, session, cmd)
	}
	owner, ok := p.bindings.(productionOwner)
	if !ok {
		return false, canvas.ErrServiceConflict
	}
	return owner.ProductionAccepted(ctx, p.tx, actor, id, session, cmd)
}

type productionCommand struct {
	id    uuid.UUID
	actor identity.Principal
	input canvas.YjsCommandInput
	local canvas.PreparedYjsCommands
}

func (p productionCanvas) PrepareCommands(ctx context.Context, actor identity.Principal, id uuid.UUID, input canvas.YjsCommandInput) (productionCommand, error) {
	out := productionCommand{id: id, actor: actor, input: input}
	if p.bindings == nil {
		local, err := canvas.NewYjsService(canvasStore(p.tx), p.runtime).PrepareCommands(ctx, actor, id, input)
		out.local = local
		return out, err
	}
	// The owner checks semantic input and original receipts together. An
	// earlier successful write may have already advanced the source revision.
	return out, nil
}

func (p productionCanvas) CommitCommands(ctx context.Context, actor identity.Principal, in productionCommand) (canvas.YjsReceipt, error) {
	if p.bindings == nil {
		return canvas.NewYjsService(canvasStore(p.tx), p.runtime).CommitCommands(ctx, actor, in.local)
	}
	owner, ok := p.bindings.(productionOwner)
	if !ok || in.actor.ID != actor.ID || in.actor.OrgID != actor.OrgID || in.actor.ScopeID != actor.ScopeID {
		return canvas.YjsReceipt{}, canvas.ErrServiceConflict
	}
	return owner.CommitProduction(ctx, p.tx, actor, in.id, in.input)
}

// ProductionState lets media tools reuse the same bound Canvas owner.
func (p productionCanvas) ProductionState(ctx context.Context, db *gorm.DB, actor identity.Principal, id uuid.UUID) (canvas.YjsState, error) {
	p.tx = db
	return p.LoadYjs(ctx, actor, id)
}

type documentOwner interface {
	ChangeDocument(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, string, *canvas.CreateInput, *canvas.RenameInput) (graph.Document, error)
}

func (p productionCanvas) Create(ctx context.Context, actor identity.Principal, project uuid.UUID, key string, input canvas.CreateInput) (graph.Document, error) {
	if p.bindings == nil {
		return canvasService(p.tx).Create(ctx, actor, project, key, input)
	}
	owner, ok := p.bindings.(documentOwner)
	if !ok {
		return graph.Document{}, canvas.ErrServiceConflict
	}
	return owner.ChangeDocument(ctx, p.tx, actor, project, uuid.Nil, key, &input, nil)
}
func (p productionCanvas) Rename(ctx context.Context, actor identity.Principal, id uuid.UUID, key string, input canvas.RenameInput) (graph.Document, error) {
	if p.bindings == nil {
		return canvasService(p.tx).Rename(ctx, actor, id, key, input)
	}
	owner, ok := p.bindings.(documentOwner)
	if !ok {
		return graph.Document{}, canvas.ErrServiceConflict
	}
	return owner.ChangeDocument(ctx, p.tx, actor, uuid.Nil, id, key, nil, &input)
}
