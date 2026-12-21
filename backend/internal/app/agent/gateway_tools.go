package agent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewaydomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const creationOrigin = "agent_creation"

// WithGateway installs the only paid generation and funds authority for Agent tools.
func (b *Boundary) WithGateway(runtime *aigateway.Runtime) *Boundary { b.gateway = runtime; return b }
func gatewayWorkerAuthority(ctx context.Context, tx *gorm.DB, a identity.Principal, sid, pid uuid.UUID, admin bool) error {
	if admin || a.ID == uuid.Nil || sid != a.ScopeID {
		return gatewaydomain.ErrForbidden
	}
	if _, err := scopewire.ProvideScopeAccess(tx).Resolve(ctx, a.ID, sid, true); err != nil {
		return err
	}
	// Wallet reads are scoped to the authenticated payer, independent of a project.
	if pid == uuid.Nil {
		return nil
	}
	active, err := pgworkspace.ActiveProjectForScope(ctx, tx, sid, pid)
	if err != nil {
		return err
	}
	if !active {
		return gatewaydomain.ErrForbidden
	}
	return nil
}
func (b *Boundary) gatewayCreation(tx *gorm.DB, root uuid.UUID) (aigateway.Creation, error) {
	if b.gateway == nil {
		return aigateway.Creation{}, domain.ErrUnavailable
	}
	runtime := *b.gateway
	runtime.DB = tx
	return aigateway.Creation{Runtime: &runtime, CanvasBindings: b.canvasBindings, Authorize: gatewayWorkerAuthority, Run: root, Origin: creationOrigin, RunLimit: aigateway.ApprovedRunLimit, Permit: aigateway.AgentPermit}, nil
}

// Apply only after matching a locked, approved proposal. If its frozen inputs,
// price or available funds changed before dispatch, persist the refusal once.
// Uncertain outcomes and existing requests still require the original receipt.
func confirmationError(ctx context.Context, tx *gorm.DB, err error, operations ...uuid.UUID) error {
	declined := errors.Is(err, domain.ErrConflict) || errors.Is(err, domain.ErrBudget) ||
		errors.Is(err, gatewaydomain.ErrConflict) || errors.Is(err, gatewaydomain.ErrUnavailable) ||
		errors.Is(err, gatewaydomain.ErrFunds) || errors.Is(err, gatewaydomain.ErrBudget)
	if !declined || len(operations) == 0 {
		return businessError(err)
	}
	for _, id := range operations {
		if id == uuid.Nil {
			return err
		}
		admitted, readErr := pgateway.HasRequest(ctx, tx, id)
		if readErr != nil {
			return readErr
		}
		if admitted {
			return err
		}
	}
	return errors.Join(domain.ErrConfirmationNotAdmitted, businessError(err))
}

func (b *Boundary) gatewayQuote(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var input quoteInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallResult{}, err
	}
	if input.hasResultReference() {
		if err := bindResultReferences(ctx, tx, s, in.Grant.RootRunID, &input); err != nil {
			return domain.CallResult{}, err
		}
	}
	items, err := b.gatewayItems(ctx, tx, s, in.Grant.RootRunID, []quoteInput{input})
	if err != nil {
		return domain.CallResult{}, err
	}
	creation, err := b.gatewayCreation(tx, in.Grant.RootRunID)
	if err != nil {
		return domain.CallResult{}, err
	}
	quote, err := creation.Quote(ctx, app.Principal(s), s.ProjectID, key.String(), items[0])
	if err != nil {
		return domain.CallResult{}, err
	}
	model, err := pgateway.ReadQuoteModel(ctx, tx, quote.OperationID)
	if err != nil {
		return domain.CallResult{}, err
	}
	raw, err := json.Marshal(map[string]any{"operation_id": quote.OperationID, "quote_micros": quote.QuoteMicros, "quote_detail": quote.QuoteDetail, "expires_at": quote.ExpiresAt, "price_version": model.VersionID(), "model_version": model.VersionID(), "source": input.Source})
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}

// gatewayItems applies the admitted conversation settings to single and batch quotes
// in the same transaction as their MCP receipt. The model cannot replace these pins.
func (b *Boundary) gatewayItems(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, inputs []quoteInput) ([]operationhttp.QuoteItemRequest, error) {
	if err := validateTurnaroundQuotes(ctx, tx, scope, run, inputs); err != nil {
		return nil, err
	}
	if err := b.checkShotQuote(ctx, tx, scope, run, inputs); err != nil {
		return nil, err
	}
	raw, err := pgagent.ReadRunMediaPreferences(ctx, tx, run)
	if err != nil {
		return nil, err
	}
	prefs, err := domain.DecodeMediaPreferences(raw)
	if err != nil {
		return nil, err
	}
	if err = bindSelectedMedia(ctx, tx, run, inputs); err != nil {
		return nil, err
	}
	items := make([]operationhttp.QuoteItemRequest, 0, len(inputs))
	for _, input := range inputs {
		item, err := input.gatewayItem(ctx, tx, scope, prefs)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, nil
}

func bindSelectedMedia(ctx context.Context, tx *gorm.DB, run uuid.UUID, inputs []quoteInput) error {
	var pins app.MediaSelections
	for _, input := range inputs {
		if len(input.MediaInputs) == 0 {
			continue
		}
		if pins == nil {
			raw, err := pgagent.ReadRunMediaSelections(ctx, tx, run)
			if err != nil {
				return err
			}
			if len(raw) == 0 {
				return nil
			}
			if json.Unmarshal(raw, &pins) != nil || len(pins) == 0 || len(pins) > 90 {
				return domain.ErrInvalid
			}
		}
		if input.hasResultReference() {
			return domain.ErrConflict
		}
		for i := range input.MediaInputs {
			choice := &input.MediaInputs[i]
			revision, err := pins.Resolve(choice.MediaAssetID, choice.SubjectBindingID)
			if err != nil {
				return err
			}
			choice.ExpectedRevision = revision
		}
	}
	return nil
}

func (input quoteInput) gatewayItem(ctx context.Context, tx *gorm.DB, s domain.Scope, prefs *domain.MediaPreferences) (operationhttp.QuoteItemRequest, error) {
	var item operationhttp.QuoteItemRequest
	if input.Source != nil && s.CanvasID != nil && input.Source.CanvasID != *s.CanvasID {
		return item, domain.ErrNotFound
	}
	item = operationhttp.QuoteItemRequest{ModelKey: input.ModelKey, Capability: input.Capability, Mode: input.Mode, Prompt: input.Prompt, Params: input.Params, OutputCount: input.OutputCount, MediaInputs: input.MediaInputs, Source: input.Source, ForceRegenerate: true}
	if prefs == nil {
		return item, nil
	}
	var preference domain.MediaPreference
	switch item.Capability {
	case "image.generate":
		preference = prefs.Image
	case "video.generate":
		preference = prefs.Video
	case "":
		if item.Mode == "text_to_text" {
			item.Capability = "text.generate"
			return item, nil
		}
		return item, domain.ErrInvalid
	default:
		return item, nil
	}
	model, err := app.ResolveMediaPreference(ctx, aigateway.Catalog{DB: tx, Worker: true}, app.Principal(s), s.ProjectID, item.Capability, item.Mode, item.ModelKey, preference)
	if err != nil {
		return item, err
	}
	item.ModelKey = model.Key
	item.ExpectedModelVersion = model.CurrentVersion.ID
	item.Params, err = preference.ApplyParams(item.Params)
	return item, err
}

func newGatewayQuote(ctx context.Context, tx *gorm.DB, s domain.Scope, run, id uuid.UUID) (aigateway.PendingCreationQuote, error) {
	pin, err := runShotSelection(ctx, tx, s, run)
	if err != nil {
		return aigateway.PendingCreationQuote{}, err
	}
	if pin != nil {
		return aigateway.PendingCreationQuote{}, domain.ErrBlocked
	}
	sheet, err := pgagent.ReadTurnarounds(ctx, tx, run)
	if err != nil {
		return aigateway.PendingCreationQuote{}, err
	}
	if len(sheet) > 1 {
		return aigateway.PendingCreationQuote{}, domain.ErrBlocked
	}
	if len(sheet) == 1 {
		if err = checkTurnaround(ctx, tx, s, sheet[0]); err != nil {
			return aigateway.PendingCreationQuote{}, err
		}
	}
	quote, err := aigateway.LockPendingCreationQuote(ctx, tx, app.Principal(s), s.ProjectID, run, id, creationOrigin)
	return quote, businessError(err)
}

// Each proposal, decision and confirmation reads the current owner again.
// A batch shares a revision only within this validation and scope.
func (v proposalValidator) quoteRevision(ctx context.Context, s domain.Scope, source aigateway.QuoteCanvasSource, revisions map[uuid.UUID]int64) (int64, error) {
	if s.CanvasID != nil && source.CanvasID != uuid.Nil && *s.CanvasID != source.CanvasID {
		return 0, domain.ErrNotFound
	}
	if source.CanvasID == uuid.Nil {
		if s.CanvasID == nil {
			return 0, nil
		}
		source.CanvasID = *s.CanvasID
	}
	revision, seen := revisions[source.CanvasID]
	if !seen {
		if v.canvas != nil {
			doc, err := v.canvas.ReadDocumentMetadata(ctx, source.CanvasID)
			if err != nil {
				return 0, businessError(err)
			}
			if doc.CanvasID != source.CanvasID || doc.ProjectID != s.ProjectID || doc.ScopeID != s.ScopeID {
				return 0, domain.ErrNotFound
			}
			if doc.Revision < 1 {
				return 0, domain.ErrConflict
			}
			revision = doc.Revision
		} else {
			var err error
			revision, err = pgcanvas.LockQuoteDocumentRevision(ctx, v.tx, s.ProjectID, source.CanvasID)
			if err != nil {
				return 0, err
			}
		}
		if revisions != nil {
			revisions[source.CanvasID] = revision
		}
	}
	if source.Revision > 0 && source.Revision != revision {
		return 0, domain.ErrConflict
	}
	return revision, nil
}

func gatewayTask(ctx context.Context, tx *gorm.DB, a identity.Principal, p, id uuid.UUID) (operation.TaskDetail, error) {
	return (aigateway.Creation{Runtime: &aigateway.Runtime{DB: tx}, Authorize: gatewayWorkerAuthority}).Task(ctx, a, p, id)
}
