package agent

import (
	"context"
	"encoding/json"
	"time"

	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Boundary owns the business services and formal command adapters.
type Boundary struct {
	definitions                *bible.Service
	gateway                    *aigateway.Runtime
	Store                      *pg.Store
	Capabilities               app.Capabilities
	bindings                   []toolBinding
	db                         *gorm.DB
	canvasRuntime              canvas.YjsCommandRuntime
	canvasNotify               func(uuid.UUID)
	canvasBindings             CanvasBindingReader
	canvasToolsRegistered      bool
	mediaObjects               media.ObjectReader
	documentExtractor          script.SourceExtractor
	sourceObjects              script.PrivateObjects
	sourceOwner                *script.SourceService
	creditOperationSagaEnabled bool
}

// WithCanvasNotification wakes collaboration subscribers after a committed tool write.
func (b *Boundary) WithCanvasNotification(notify func(uuid.UUID)) *Boundary {
	b.canvasNotify = notify
	return b
}

// CanvasBindingReader reads the owning service's current document binding.
type CanvasBindingReader interface {
	ReadDocumentBinding(context.Context, uuid.UUID) (canvas.Location, error)
	ReadDocumentMetadata(context.Context, uuid.UUID) (canvas.DocumentBinding, error)
}

func (b *Boundary) hasCanvas() bool {
	return b != nil && (b.canvasRuntime != nil || b.canvasBindings != nil)
}

// WithCanvasBindings installs the owner of external Canvas document bindings.
func (b *Boundary) WithCanvasBindings(reader CanvasBindingReader) *Boundary {
	b.canvasBindings = reader
	if reader != nil {
		b.registerCanvasTools()
		b.Store.WithGoalSource(func(ctx context.Context, _ *gorm.DB, project, doc, node uuid.UUID, revision int64) (bool, error) {
			owner, ok := reader.(interface {
				LiveGoalNode(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, int64) (bool, error)
			})
			if !ok {
				return false, canvas.ErrServiceConflict
			}
			return owner.LiveGoalNode(ctx, project, doc, node, revision)
		})
	}
	return b
}

// WithDocumentExtractor installs the remote Creation document capability.
// An absent extractor fails closed for documents, without affecting visuals.
func (b *Boundary) WithDocumentExtractor(extractor script.SourceExtractor) *Boundary {
	if b != nil {
		b.documentExtractor = extractor
	}
	return b
}

// WithCreditOperationSaga enables event-driven freezes for Agent confirmations.
func (b *Boundary) WithCreditOperationSaga(enabled bool) *Boundary {
	if b != nil {
		b.creditOperationSagaEnabled = enabled
	}
	return b
}

// NewBoundary injects the owning business adapters for the Agent boundary.
func NewBoundary(database *gorm.DB, model app.ModelCapability) *Boundary {
	b := &Boundary{Store: NewBusinessStore(database, ProvideControlAccess, time.Now), db: database}
	b.bindings = append(append(b.businessTools(), creationTools()...), b.exportTools()...)
	b.Store.WithTurnaroundValidator(checkTurnaround)
	b.Store.WithReceiptValidator(b.verifyToolReplay)
	b.Store.WithFlowSource(func(ctx context.Context, tx *gorm.DB, scope domain.Scope, pin app.FlowSource) error {
		state, err := b.production(tx).LoadYjs(ctx, app.Principal(scope), pin.CanvasID)
		if err != nil {
			return businessError(err)
		}
		if state.Document.ProjectID != scope.ProjectID || !state.Document.Permissions.Write {
			return domain.ErrNotFound
		}
		if state.CommandDocument.Revision != pin.Revision || int64(state.CommitSeq) != pin.CommitSeq {
			return domain.ErrConflict
		}
		return nil
	})
	b.bindings = append(b.bindings, evidenceTools()...)
	b.Store.WithProposalValidator(func(tx *gorm.DB) app.DecisionValidator { return b.proposalValidator(tx) })
	b.Capabilities.Model = model
	for _, binding := range b.bindings {
		b.Capabilities.Tools = append(b.Capabilities.Tools, app.Tool{Descriptor: binding.descriptor})
	}
	b.Capabilities.Snapshot = func(ctx context.Context, s domain.Scope) (any, error) {
		return b.projectSnapshot(ctx, s)
	}
	b.Capabilities.RunSnapshot = b.runSnapshot
	return b
}

// AtomicTool executes a business tool in the transaction that owns its receipt.
func (b *Boundary) AtomicTool(ctx context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
	if name == episodePlanTool {
		return b.readEpisodePlan(ctx, in)
	}
	if name == "script_excerpt_read" {
		return b.readScriptExcerpt(ctx, in)
	}
	if name == "script_source_publish" {
		return b.executeSourcePublication(ctx, in)
	}
	if name == "media_image_inspect" {
		return b.executeMediaImage(ctx, in)
	}
	if name == "media_reference_inspect" {
		return b.executeMediaReference(ctx, in)
	}
	if name == shotDeliveryCreateTool {
		return b.executeShotDelivery(ctx, in)
	}
	if name == "canvas_commands" {
		return b.executeCanvasCommands(ctx, in)
	}
	if name == appendCanvasDraftsTool {
		return b.appendCanvasDrafts(ctx, in)
	}
	for _, binding := range b.bindings {
		if binding.descriptor.Name != name {
			continue
		}
		return b.Store.ExecuteAtomicTool(ctx, name, in, func(tx *gorm.DB, s domain.Scope, key uuid.UUID) (domain.CallResult, error) {
			switch name {
			case "canvas_get", "canvas_snapshot", "canvas_selection_read", "canvas_shot_field_propose", "canvas_rename":
				target, err := b.canvasTargetScope(ctx, tx, s)
				if err != nil {
					return domain.CallResult{}, err
				}
				s = target
			default:
				if binding.descriptor.Effect == "write" {
					if err := b.requireSourceWriteTarget(ctx, tx, s); err != nil {
						return domain.CallResult{}, err
					}
				}
			}
			switch name {
			case productReadTool:
				return readProduct(ctx, tx, s, in)
			case resultReferenceTool:
				return readResultReference(ctx, tx, s, in)
			case batchQuoteTool:
				return b.quoteBatch(ctx, tx, s, key, in)
			case batchProposeTool:
				return b.proposeBatch(ctx, tx, s, key, in)
			case batchConfirmTool:
				return b.confirmBatch(ctx, tx, s, key, in)
			case shotDeliveryProposeTool:
				return b.proposeShotDelivery(ctx, tx, s, key, in)
			case "operation_quote":
				return b.gatewayQuote(ctx, tx, s, key, in)
			case "operation_propose":
				return b.proposeOperation(ctx, tx, s, key, in)
			case "operation_confirm":
				return b.confirmOperation(ctx, tx, s, key, in)
			}
			out, err := binding.run(ctx, tx, s, key, in.Input)
			if err != nil {
				return domain.CallResult{}, businessError(err)
			}
			raw, err := json.Marshal(out)
			if err != nil {
				return domain.CallResult{}, businessError(err)
			}
			return domain.CallResult{Status: "completed", Result: raw}, nil
		})
	}
	return domain.CallReceipt{}, domain.ErrNotFound
}

// BusinessHandler constructs the internal service-authenticated business handler.
func (b *Boundary) BusinessHandler(token string) *agenthttp.BusinessHandler {
	return agenthttp.NewBusinessHandler(b.Store, b.Capabilities, token).WithAtomicTools(b.AtomicTool).WithSkills(b.Store).WithInputSources(b.ConversationSources())
}

// IssueCanvasGrant derives the target exclusively from admitted run authority.
func (b *Boundary) IssueCanvasGrant(ctx context.Context, id uuid.UUID) (domain.Grant, error) {
	current, err := b.Store.CurrentAuthority(ctx, id)
	if err != nil {
		return domain.Grant{}, err
	}
	return b.Store.ForCanvasGrants().RegisterGrant(ctx, domain.GrantRequest{
		RootRunID: id, SubmissionID: current.SubmissionID,
		OwnerEpoch: max(1, current.OwnerEpoch), AuthorizationRevision: current.AuthorizationRevision,
		LeaseUntil: time.Now().Add(30 * time.Second),
	})
}

// CheckCanvas checks current access to the scoped canvas.
func (b *Boundary) CheckCanvas(ctx context.Context, a identity.Principal, project, id uuid.UUID) error {
	source := domain.Scope{ActorID: a.ID, OrgID: a.OrgID, ScopeID: a.ScopeID, ProjectID: project, CanvasID: &id}
	var binding canvas.Location
	if b.canvasBindings != nil {
		var err error
		binding, err = b.canvasBindings.ReadDocumentBinding(ctx, id)
		if err != nil {
			return businessError(err)
		}
	}
	return b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access := scopewire.ProvideProjectContentAccess(tx)
		if _, err := access.Authorize(ctx, a, project, false); err != nil {
			return businessError(err)
		}
		if b.canvasBindings == nil {
			_, err := b.canvasTargetScope(ctx, tx, source)
			return err
		}
		target, err := authorizedCanvasScope(ctx, tx, source, binding)
		if err != nil {
			return err
		}
		a.OrgID, a.ScopeID = target.OrgID, target.ScopeID
		_, err = access.Authorize(ctx, a, target.ProjectID, false)
		return businessError(err)
	})
}
