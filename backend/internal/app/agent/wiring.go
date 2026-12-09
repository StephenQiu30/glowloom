package agent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Boundary owns the business services and formal command adapters.
type Boundary struct {
	gateway                    *aigateway.Runtime
	Store                      *pg.Store
	Capabilities               app.Capabilities
	bindings                   []toolBinding
	db                         *gorm.DB
	canvasRuntime              canvas.YjsCommandRuntime
	canvasNotify               func(uuid.UUID)
	canvasBindings             CanvasBindingReader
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
}

func (b *Boundary) WithCanvasBindings(reader CanvasBindingReader) *Boundary {
	b.canvasBindings = reader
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
	b := &Boundary{Store: pg.NewStore(database, ProvideControlAccess, time.Now), db: database, bindings: append(append(businessTools(), creationTools()...), exportTools()...)}
	b.Store.WithReceiptValidator(verifyEvidenceReplay)
	b.bindings = append(b.bindings, evidenceTools()...)
	b.Store.WithProposalValidator(func(tx *gorm.DB) app.DecisionValidator { return proposalValidator{tx: tx, gateway: b.gateway} })
	b.Capabilities.Model = model
	for _, binding := range b.bindings {
		b.Capabilities.Tools = append(b.Capabilities.Tools, app.Tool{Descriptor: binding.descriptor})
	}
	b.Capabilities.Snapshot = func(ctx context.Context, s domain.Scope) (any, error) {
		var out map[string]any
		err := database.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			actor := app.Principal(s)
			project, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, actor, s.ProjectID, false)
			if err != nil {
				return err
			}
			if project.OwnerScopeID != s.ScopeID {
				return domain.ErrGrant
			}
			canvases, err := canvasService(tx).List(ctx, actor, s.ProjectID)
			if err != nil {
				return err
			}
			script, err := scriptService(tx).Workspace(ctx, scriptwire.Actor(actor), s.ProjectID)
			if err != nil {
				return err
			}
			memory, err := workspacepg.ReadActiveProjectMemories(tx, s.ProjectID)
			if err != nil {
				return err
			}
			var facts map[string]any
			if err := tx.Raw(`SELECT id,revision,name,description,aspect_ratio,resolution,style_type,style_subtype,style_preset_id FROM workspace.project WHERE id=?`, s.ProjectID).Scan(&facts).Error; err != nil {
				return err
			}
			out = map[string]any{
				"canvases": canvases, "script": script, "project": facts,
				"project_memory": memory, "project_memory_version": workspacepg.ProjectMemoryVersion(memory),
			}
			if s.CanvasID != nil {
				for _, doc := range canvases {
					if doc.ID == *s.CanvasID {
						out["active_canvas"] = doc
						return nil
					}
				}
				target, err := canvasTargetScope(ctx, tx, s)
				if err != nil {
					return err
				}
				doc, err := canvasService(tx).Get(ctx, app.Principal(target), *s.CanvasID)
				if err != nil {
					return businessError(err)
				}
				out["active_canvas"] = doc
			}
			return nil
		})
		return out, err
	}
	b.Capabilities.RunSnapshot = func(ctx context.Context, g domain.Grant) (any, error) {
		g, err := b.Store.ValidateGrant(ctx, g)
		if err != nil {
			return nil, err
		}
		authority, err := b.Store.CurrentAuthority(ctx, g.RootRunID)
		if err != nil {
			return nil, err
		}
		out, err := b.Capabilities.Snapshot(ctx, g.Scope)
		if err != nil {
			return nil, err
		}
		deliveries, err := shotDeliverySnapshot(ctx, database.WithContext(ctx), g)
		if err != nil {
			return nil, err
		}
		view := out.(map[string]any)
		view["shot_deliveries"] = deliveries
		completion, err := goalCompletion(authority.GoalContract, deliveries)
		if err != nil {
			return nil, err
		}
		cost, err := b.Store.CostSnapshot(ctx, g.RootRunID)
		if err != nil {
			return nil, err
		}
		view["goal_contract"] = authority.GoalContract
		view["goal_completion"] = completion
		operations, err := productionOperationsSnapshot(ctx, database.WithContext(ctx), g)
		if err != nil {
			return nil, err
		}
		view["production_operations"] = operations
		view["cost"] = cost
		return view, nil
	}
	return b
}

// ActiveProjectMemory reads currently confirmed L3 project constraints and version hash.
func (b *Boundary) ActiveProjectMemory(ctx context.Context, projectID uuid.UUID) (any, string, error) {
	items, err := workspacepg.ReadActiveProjectMemories(b.db.WithContext(ctx), projectID)
	if err != nil {
		return nil, "", err
	}
	return items, workspacepg.ProjectMemoryVersion(items), nil
}

// ActiveProjectEvidenceVersion computes a deterministic version hash over currently
// authorized project evidence sources so Agent can invalidate stale session summaries
// whenever documents, scripts, or project decisions change.
func (b *Boundary) ActiveProjectEvidenceVersion(ctx context.Context, projectID uuid.UUID) (string, error) {
	var rows []struct {
		Kind            string
		ID              string
		Revision        int64
		IdentityVersion string
	}
	if err := b.db.WithContext(ctx).Raw(
		`SELECT DISTINCT kind, id::text AS id, revision, identity_version FROM workspace.current_project_evidence WHERE project_id = ? ORDER BY kind, id, revision, identity_version`,
		projectID,
	).Scan(&rows).Error; err != nil {
		return "", err
	}
	if len(rows) == 0 {
		return "", nil
	}
	h := sha256.New()
	for _, r := range rows {
		_, _ = fmt.Fprintf(h, "%s:%s:%d:%s\n", r.Kind, r.ID, r.Revision, r.IdentityVersion)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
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
	if name == storyboardWriteTool {
		return b.executeStoryboardWrite(ctx, in)
	}
	for _, binding := range b.bindings {
		if binding.descriptor.Name != name {
			continue
		}
		return b.Store.ExecuteAtomicTool(ctx, name, in, func(tx *gorm.DB, s domain.Scope, key uuid.UUID) (domain.CallResult, error) {
			switch name {
			case "canvas_get", "canvas_snapshot", "canvas_selection_read", "canvas_shot_field_propose", "canvas_rename", storyboardReadTool:
				target, err := canvasTargetScope(ctx, tx, s)
				if err != nil {
					return domain.CallResult{}, err
				}
				s = target
			default:
				if binding.descriptor.Effect == "write" {
					if err := requireSourceWriteTarget(ctx, tx, s); err != nil {
						return domain.CallResult{}, err
					}
				}
			}
			switch name {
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
	handler := agenthttp.NewBusinessHandler(b.Store, b.Capabilities, token).WithAtomicTools(b.AtomicTool).WithSkills(b.Store).WithInputSources(b.ConversationSources())
	if tools := b.CanvasMCPTools(); len(tools) > 0 {
		handler.WithCanvasMCP(tools, b.AtomicCanvasTool)
	}
	return handler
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

// NewCanvasBoundary binds only Canvas tools to the Canvas audience in this process.
func NewCanvasBoundary(database *gorm.DB) *Boundary {
	return &Boundary{db: database, Store: pg.NewStore(database, ProvideControlAccess, time.Now).ForCanvasGrants().WithReceiptValidator(verifyEvidenceReplay)}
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
			_, err := canvasTargetScope(ctx, tx, source)
			return err
		}
		target, err := authorizedCanvasScope(tx, source, binding)
		if err != nil {
			return err
		}
		a.OrgID, a.ScopeID = target.OrgID, target.ScopeID
		_, err = access.Authorize(ctx, a, target.ProjectID, false)
		return businessError(err)
	})
}
