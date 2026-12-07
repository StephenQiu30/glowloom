package agent

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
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
	var n int64
	if err := tx.Raw("SELECT count(*) FROM workspace.project WHERE id=? AND owner_scope_id=? AND status='active' AND NOT is_delete", pid, sid).Scan(&n).Error; err != nil {
		return err
	}
	if n != 1 {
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
	return aigateway.Creation{Runtime: &runtime, Authorize: gatewayWorkerAuthority, Run: root, Origin: creationOrigin, RunLimit: aigateway.ApprovedRunLimit, Permit: aigateway.AgentPermit}, nil
}
func (b *Boundary) gatewayQuote(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var input quoteInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallResult{}, err
	}
	items, err := gatewayItems(ctx, tx, s, in.Grant.RootRunID, []quoteInput{input})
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
	var version uuid.UUID
	if err := tx.Raw("SELECT (contract->'Model'->>'id')::uuid FROM ai.quote WHERE id=?", quote.OperationID).Row().Scan(&version); err != nil {
		return domain.CallResult{}, err
	}
	raw, _ := json.Marshal(map[string]any{"operation_id": quote.OperationID, "quote_micros": quote.QuoteMicros, "quote_detail": quote.QuoteDetail, "expires_at": quote.ExpiresAt, "price_version": version, "model_version": version, "source": input.Source})
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, nil
}

// gatewayItems applies the admitted conversation settings to single and batch quotes
// in the same transaction as their MCP receipt. The model cannot replace these pins.
func gatewayItems(ctx context.Context, tx *gorm.DB, scope domain.Scope, run uuid.UUID, inputs []quoteInput) ([]operationhttp.QuoteItemRequest, error) {
	var raw []byte
	if err := tx.WithContext(ctx).Raw("SELECT model_selection->'media_preferences' FROM agent_business.run_authorization WHERE root_run_id=?", run).Row().Scan(&raw); err != nil {
		return nil, err
	}
	prefs, err := domain.DecodeMediaPreferences(raw)
	if err != nil {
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

func newGatewayQuote(ctx context.Context, tx *gorm.DB, s domain.Scope, run, id uuid.UUID) (operation.CreateFreeQuoteResult, uuid.UUID, error) {
	var row struct {
		Presentation, Contract []byte
		State                  string
		ActorID                uuid.UUID
	}
	q := tx.WithContext(ctx).Raw(`SELECT c.presentation,c.state,c.actor_id,q.contract FROM ai.creation c JOIN ai.quote q ON q.id=c.id
		WHERE c.id=? AND c.scope_id=? AND c.project_id=? AND q.contract->>'Run'=? AND q.contract->>'Origin'=? FOR SHARE OF c`, id, s.ScopeID, s.ProjectID, run.String(), creationOrigin).Scan(&row)
	if q.Error != nil {
		return operation.CreateFreeQuoteResult{}, uuid.Nil, q.Error
	}
	if q.RowsAffected != 1 || row.ActorID != s.ActorID {
		return operation.CreateFreeQuoteResult{}, uuid.Nil, domain.ErrNotFound
	}
	var out operation.CreateFreeQuoteResult
	var contract struct{ Model struct{ ID uuid.UUID } }
	if json.Unmarshal(row.Presentation, &out) != nil || json.Unmarshal(row.Contract, &contract) != nil {
		return out, uuid.Nil, domain.ErrInvalid
	}
	if row.State != "quoted" || !out.ExpiresAt.After(time.Now()) {
		return out, uuid.Nil, domain.ErrConflict
	}
	return out, contract.Model.ID, nil
}

func gatewayQuoteRevision(ctx context.Context, tx *gorm.DB, s domain.Scope, id uuid.UUID) (int64, error) {
	var row struct{ Source []byte }
	q := tx.WithContext(ctx).Raw("SELECT source FROM ai.creation WHERE id=? AND scope_id=? AND project_id=?", id, s.ScopeID, s.ProjectID).Scan(&row)
	if q.Error != nil {
		return 0, q.Error
	}
	if q.RowsAffected != 1 {
		return 0, domain.ErrNotFound
	}
	var source struct {
		CanvasID uuid.UUID `json:"canvas_id"`
		NodeID   uuid.UUID `json:"node_id"`
		Revision int64     `json:"revision"`
	}
	if json.Unmarshal(row.Source, &source) != nil {
		return 0, domain.ErrInvalid
	}
	if s.CanvasID != nil && source.CanvasID != uuid.Nil && *s.CanvasID != source.CanvasID {
		return 0, domain.ErrNotFound
	}
	if source.CanvasID == uuid.Nil {
		if s.CanvasID == nil {
			return 0, nil
		}
		source.CanvasID = *s.CanvasID
	}
	var revision int64
	if err := tx.Raw("SELECT revision FROM canvas.document WHERE id=? AND project_id=? AND NOT is_delete FOR SHARE", source.CanvasID, s.ProjectID).Row().Scan(&revision); err != nil {
		return 0, err
	}
	if source.Revision > 0 && source.Revision != revision {
		return 0, domain.ErrConflict
	}
	return revision, nil
}

func gatewayTask(ctx context.Context, tx *gorm.DB, a identity.Principal, p, id uuid.UUID) (operation.TaskDetail, error) {
	return (aigateway.Creation{Runtime: &aigateway.Runtime{DB: tx}, Authorize: gatewayWorkerAuthority}).Task(ctx, a, p, id)
}
