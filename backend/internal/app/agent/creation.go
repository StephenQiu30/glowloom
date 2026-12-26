package agent

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	pgbible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	bibledomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pgateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// commandSchema derives nested business argument fields from the consumed Go
// command. Trusted scope and idempotency fields are excluded at the boundary.
func commandSchema(value any) string {
	schema := argumentSchema(reflect.TypeOf(value), 0)
	if properties, ok := schema["properties"].(map[string]any); ok {
		for _, field := range []string{"project_id", "key", "request_id"} {
			delete(properties, field)
		}
	}
	raw, _ := json.Marshal(schema)
	return string(raw)
}
func argumentSchema(t reflect.Type, depth int) map[string]any {
	if t.Kind() == reflect.Pointer {
		return argumentSchema(t.Elem(), depth)
	}
	if t == reflect.TypeOf(uuid.UUID{}) {
		return map[string]any{"type": "string", "format": "uuid"}
	}
	if t == reflect.TypeOf(json.RawMessage{}) {
		// Raw JSON carries primitive, array or object operation values. The owning
		// application validates the concrete closed field policy after decoding.
		return map[string]any{}
	}
	if depth > 12 {
		return map[string]any{"type": "object"}
	}
	switch t.Kind() {
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.Array, reflect.Slice:
		return map[string]any{"type": "array", "items": argumentSchema(t.Elem(), depth+1)}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": argumentSchema(t.Elem(), depth+1)}
	case reflect.Struct:
		properties := map[string]any{}
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			name := strings.Split(f.Tag.Get("json"), ",")[0]
			if name == "-" || !f.IsExported() {
				continue
			}
			if name == "" {
				name = f.Name
			}
			properties[name] = argumentSchema(f.Type, depth+1)
		}
		return map[string]any{"type": "object", "properties": properties, "additionalProperties": false}
	default:
		return map[string]any{}
	}
}
func bibleService(tx *gorm.DB) *bible.Service {
	return bible.NewService(pgbible.NewStore(tx, pgbible.Factories{Access: func(inner *gorm.DB) bible.ProjectAccess {
		return biblewire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
	}, Scopes: func(inner *gorm.DB) bible.ScriptScopes {
		return bibleScopes{pgscript.NewBibleScopes(inner, scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner)))}
	}, Results: func(inner *gorm.DB) bible.GeneratedResults { return extractedResults{inner} }}), time.Now)
}

type extractedResults struct{ tx *gorm.DB }

func (r extractedResults) read(ctx context.Context, a identity.Principal, pid, operationID, outputID uuid.UUID, out any) (bibledomain.ResultSource, error) {
	task, err := gatewayTask(ctx, r.tx, a, pid, operationID)
	if err != nil {
		return bibledomain.ResultSource{}, err
	}
	if task.Status != "completed" {
		return bibledomain.ResultSource{}, domain.ErrBlocked
	}
	for _, output := range task.Outputs {
		if output.ID != outputID || output.Text == nil || output.TextTruncated || output.ModerationStatus != "passed" && (output.ModerationStatus != "skipped" || output.OutputPolicy != "unreviewed_text_v1") {
			continue
		}
		if err = decode(json.RawMessage(*output.Text), out); err != nil {
			return bibledomain.ResultSource{}, err
		}
		hash, err := pgateway.ReadQuoteInputHash(ctx, r.tx, operationID)
		if err != nil {
			return bibledomain.ResultSource{}, err
		}
		return bibledomain.ResultSource{OperationID: operationID, OutputID: outputID, OutputSHA256: domain.RawHash([]byte(*output.Text)), InputSHA256: hash}, nil
	}
	return bibledomain.ResultSource{}, domain.ErrNotFound
}
func (r extractedResults) Character(ctx context.Context, a bible.Actor, pid, op, output uuid.UUID) (bible.CharacterInput, bibledomain.ResultSource, error) {
	var content bible.CharacterInput
	source, err := r.read(ctx, biblewire.IdentityActor(a), pid, op, output, &content)
	return content, source, err
}
func (r extractedResults) Location(ctx context.Context, a bible.Actor, pid, op, output uuid.UUID) (bibledomain.LocationContent, bibledomain.ResultSource, error) {
	var content bibledomain.LocationContent
	source, err := r.read(ctx, biblewire.IdentityActor(a), pid, op, output, &content)
	return content, source, err
}
func (r extractedResults) Prop(ctx context.Context, a bible.Actor, pid, op, output uuid.UUID) (bibledomain.PropContent, bibledomain.ResultSource, error) {
	var content bibledomain.PropContent
	source, err := r.read(ctx, biblewire.IdentityActor(a), pid, op, output, &content)
	return content, source, err
}

type quoteInput struct {
	ResultReferences []app.ImageReference            `json:"result_references,omitempty"`
	ResultReference  *app.ImageReference             `json:"result_reference,omitempty"`
	ModelKey         string                          `json:"model_key"`
	Capability       string                          `json:"capability"`
	Mode             string                          `json:"mode"`
	Prompt           string                          `json:"prompt"`
	Params           json.RawMessage                 `json:"params"`
	OutputCount      int32                           `json:"output_count"`
	MediaInputs      []operationhttp.QuoteMediaInput `json:"media_inputs,omitempty"`
	Source           *operationdomain.CanvasSource   `json:"source,omitempty"`
}

func creationTools() []toolBinding {
	return []toolBinding{
		tool(resultReferenceTool, "从本会话已批准的清单按原位置解析图片，仅返回可复核的素材引用", "read", commandSchema(resultSelection{}), nil),
		tool(batchQuoteTool, "按清单建立一批独立生成报价，保留每项提示词与金额", "write", commandSchema(batchQuoteInput{}), nil),
		tool(batchProposeTool, "将原批次的完整有序报价清单提交给用户批准", "write", `{"type":"object","properties":{"batch_id":{"type":"string","format":"uuid"},"expected_canvas_revision":{"type":"integer","minimum":0}},"required":["batch_id"],"additionalProperties":false}`, nil),
		tool(batchConfirmTool, "确认用户已批准的整份冻结清单", "write", `{"type":"object","properties":{"batch_id":{"type":"string","format":"uuid"}},"required":["batch_id"],"additionalProperties":false}`, nil),
		tool("operation_propose", "提交原真实报价的生成提案并立即停止整棵运行树的新模型/写工具，等待用户批准", "write", `{"type":"object","properties":{"operation_id":{"type":"string","format":"uuid"},"expected_canvas_revision":{"type":"integer","minimum":0}},"required":["operation_id"],"additionalProperties":false}`, nil),

		tool("operation_confirm", "仅确认当前已批准提案中的原正式报价；同事务复核grant、画布/价格、预算并持久生成任务", "write", `{"type":"object","properties":{"operation_id":{"type":"string","format":"uuid"}},"required":["operation_id"],"additionalProperties":false}`, nil),

		tool("bible_change", "创建、修改、确认人物/场景/道具，或采用真实生成结果；版本由正式业务命令校验", "write", commandSchema(bible.Command{}), func(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, raw json.RawMessage) (any, error) {
			var in bible.Command
			if err := decode(raw, &in); err != nil {
				return nil, err
			}
			if in.ProjectID != uuid.Nil || in.Key != uuid.Nil || in.RequestID != uuid.Nil {
				return nil, domain.ErrInvalid
			}
			in.ProjectID = s.ProjectID
			in.Key = key
			in.RequestID = key
			return bibleService(tx).Change(ctx, biblewire.Actor(app.Principal(s)), in)
		}),
		tool("script_adopt", "按剧本/分集双版本采用正式剧本版本", "write", commandSchema(script.AdoptCommand{}), func(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, raw json.RawMessage) (any, error) {
			var in script.AdoptCommand
			if err := decode(raw, &in); err != nil {
				return nil, err
			}
			if in.ProjectID != uuid.Nil || in.Key != uuid.Nil || in.RequestID != uuid.Nil {
				return nil, domain.ErrInvalid
			}
			in.ProjectID = s.ProjectID
			in.Key = key
			in.RequestID = key
			store := pgscript.NewSourceStore(tx, func(inner *gorm.DB) script.ProjectAccess {
				return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
			})
			return script.NewAdoptService(store, time.Now).Adopt(ctx, scriptwire.Actor(app.Principal(s)), in)
		}),
		tool("script_confirm_split", "确认完整分集边界与映射；保留既有正式剧集身份", "write", commandSchema(script.SplitCommand{}), func(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, raw json.RawMessage) (any, error) {
			var in script.SplitCommand
			if err := decode(raw, &in); err != nil {
				return nil, err
			}
			if in.ProjectID != uuid.Nil || in.Key != uuid.Nil || in.RequestID != uuid.Nil {
				return nil, domain.ErrInvalid
			}
			in.ProjectID = s.ProjectID
			in.Key = key
			in.RequestID = key
			store := pgscript.NewSourceStore(tx, func(inner *gorm.DB) script.ProjectAccess {
				return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
			})
			return script.NewEpisodeService(store, nil, time.Now).ConfirmSplit(ctx, scriptwire.Actor(app.Principal(s)), in)
		}),
		tool("operation_quote", "建立统一网关冻结报价，不确认费用；随后提交提案并取得用户批准", "write", commandSchema(quoteInput{}), nil),
	}
}

// proposalValidator uses live owning application facts at approval and again
// immediately before confirmation; no model-supplied price or revision is trusted.
func (b *Boundary) proposalValidator(tx *gorm.DB) proposalValidator {
	return proposalValidator{tx: tx, gateway: b.gateway, canvas: b.canvasBindings}
}

type proposalValidator struct {
	canvas  CanvasBindingReader
	tx      *gorm.DB
	gateway *aigateway.Runtime
}

func (v proposalValidator) ValidateProposal(ctx context.Context, s domain.Scope, p domain.ProposalInput) error {
	var kind struct {
		Kind string `json:"kind"`
	}
	if json.Unmarshal(p.Candidate, &kind) == nil && kind.Kind == operationBatchKind {
		_, err := v.validateBatch(ctx, s, p)
		return err
	}
	var delivery shotDeliveryCandidate
	if json.Unmarshal(p.Candidate, &delivery) == nil && delivery.Kind == shotDeliveryCandidateKind {
		if p.BudgetMicros != 0 || p.PriceVersion != shotDeliveryPriceVersion || p.CanvasRevision != delivery.Input.ExpectedRevision {
			return domain.ErrConflict
		}
		checked, err := loadShotCandidate(ctx, v.canvas, v.tx, s, delivery.Input)
		if err != nil {
			return err
		}
		if !delivery.matches(checked.task, checked.asset) {
			return domain.ErrConflict
		}
		return nil
	}
	var candidate struct {
		OperationID uuid.UUID `json:"operation_id"`
	}
	if json.Unmarshal(p.Candidate, &candidate) != nil || candidate.OperationID == uuid.Nil {
		return domain.ErrInvalid
	}
	_, err := v.validateOperation(ctx, s, p, candidate.OperationID)
	return err
}

func (v proposalValidator) validateOperation(ctx context.Context, s domain.Scope, p domain.ProposalInput, id uuid.UUID) (aigateway.PendingCreationQuote, error) {
	var empty aigateway.PendingCreationQuote
	if v.gateway == nil {
		return empty, domain.ErrUnavailable
	}
	quoted, err := newGatewayQuote(ctx, v.tx, s, p.Grant.RootRunID, id)
	if err != nil {
		return empty, err
	}
	if quoted.AuthorizedMicros != p.BudgetMicros || p.PriceVersion != quoted.ModelVersion.String() {
		return empty, domain.ErrConflict
	}
	revision, err := v.quoteRevision(ctx, s, quoted.Source, nil)
	if err != nil {
		return empty, err
	}
	if revision != p.CanvasRevision {
		return empty, domain.ErrConflict
	}
	var frozen map[string]json.RawMessage
	if json.Unmarshal(p.Candidate, &frozen) != nil {
		return empty, domain.ErrInvalid
	}
	// Reminders describe the original run; all commercial fields must match.
	delete(frozen, "reminder_reasons")
	expected := operationCandidate(quoted, s.CanvasID, revision)
	// Older signed proposals did not project the node ID. Their immutable
	// operation still pins the original source. Never accept a substituted ID.
	if _, projected := frozen["node_id"]; !projected {
		delete(expected, "node_id")
	}
	if domain.ContentHash(frozen) != domain.ContentHash(expected) {
		return empty, domain.ErrConflict
	}
	return quoted, v.checkAvailableCredits(ctx, s, quoted.Quote.QuoteMicros)
}

func (v proposalValidator) checkAvailableCredits(ctx context.Context, s domain.Scope, budgetMicros int64) error {
	available, err := pgateway.AvailableCredits(ctx, v.tx, s.ScopeID, s.ActorID, s.ProjectID, uuid.Nil)
	if err != nil {
		return err
	}
	if credits := budgetMicros / billingdomain.MicrosPerCredit; credits > available || credits == available && budgetMicros%billingdomain.MicrosPerCredit != 0 {
		return domain.ErrBudget
	}

	return nil
}

var _ app.DecisionValidator = proposalValidator{}

type bibleScopes struct{ reader *pgscript.BibleScopes }

func (s bibleScopes) ValidateScopes(ctx context.Context, actor bible.Actor, pid uuid.UUID, scopes []bibledomain.LookScope) error {
	requested := make([]script.BibleLookScope, len(scopes))
	for i, v := range scopes {
		requested[i] = script.BibleLookScope{EpisodeID: v.EpisodeID, SceneKey: v.SceneKey}
	}
	return s.reader.ValidateLookScopes(ctx, scriptwire.Actor(biblewire.IdentityActor(actor)), pid, requested)
}

func (b *Boundary) confirmOperation(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var requested struct {
		OperationID uuid.UUID `json:"operation_id"`
	}
	if err := decode(in.Input, &requested); err != nil {
		return domain.CallResult{}, err
	}
	proposal, err := b.Store.ApprovedProposalInTransaction(tx, in.Grant)
	if err != nil {
		return domain.CallResult{}, err
	}
	var candidate struct {
		OperationID uuid.UUID `json:"operation_id"`
	}
	if json.Unmarshal(proposal.Candidate, &candidate) != nil || candidate.OperationID != requested.OperationID {
		return domain.CallResult{}, domain.ErrBlocked
	}
	quoted, err := (b.proposalValidator(tx)).validateOperation(ctx, s, proposal, requested.OperationID)
	if err != nil {
		return domain.CallResult{}, confirmationError(ctx, tx, err, requested.OperationID)
	}
	if quoted.AuthorizedMicros > in.MaxMicros {
		return domain.CallResult{}, domain.ErrBudget
	}
	creation, err := b.gatewayCreation(tx, in.Grant.RootRunID)
	if err != nil {
		return domain.CallResult{}, err
	}
	confirmKey := key.String()
	if quoted.ConfirmKey != uuid.Nil {
		confirmKey = quoted.ConfirmKey.String()
	}
	record, err := creation.Confirm(ctx, app.Principal(s), s.ProjectID, requested.OperationID, confirmKey)
	if err != nil {
		return domain.CallResult{}, confirmationError(ctx, tx, err, requested.OperationID)
	}
	if err = BindOperationCostInTransaction(tx.WithContext(ctx), key, record.ID); err != nil {
		return domain.CallResult{}, err
	}
	raw, err := json.Marshal(map[string]any{"operation_id": record.ID, "reservation_id": record.ID, "budget_revision": 1})
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}

// operationCandidate projects the locked quotation for both presentation and
// authorization. Payment must not depend on amounts supplied by the caller.
func operationCandidate(quoted aigateway.PendingCreationQuote, canvas *uuid.UUID, revision int64) map[string]any {
	quote, version := quoted.Quote, quoted.ModelVersion
	snapshot := map[string]any{
		"operation_id": quote.OperationID, "quote_micros": quote.QuoteMicros, "quote_detail": quote.QuoteDetail,
		"price_version": version, "model_version": version, "canvas_id": canvas,
		"canvas_revision": revision, "expires_at": quote.ExpiresAt,
	}
	if quoted.AuthorizedMicros > quote.QuoteMicros {
		snapshot["authorized_micros"] = quoted.AuthorizedMicros
	}
	if quoted.Source.NodeID != uuid.Nil && canvas != nil && *canvas == quoted.Source.CanvasID {
		snapshot["node_id"] = quoted.Source.NodeID
	}
	return snapshot
}

func (b *Boundary) proposeOperation(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var requested struct {
		OperationID            uuid.UUID `json:"operation_id"`
		ExpectedCanvasRevision *int64    `json:"expected_canvas_revision,omitempty"`
	}
	if err := decode(in.Input, &requested); err != nil {
		return domain.CallResult{}, err
	}
	quoted, err := newGatewayQuote(ctx, tx, s, in.Grant.RootRunID, requested.OperationID)
	if err != nil {
		return domain.CallResult{}, err
	}
	revision, err := b.proposalValidator(tx).quoteRevision(ctx, s, quoted.Source, nil)
	if err != nil {
		return domain.CallResult{}, err
	}
	if requested.ExpectedCanvasRevision != nil && *requested.ExpectedCanvasRevision != revision {
		return domain.CallResult{}, domain.ErrConflict
	}
	candidate, err := json.Marshal(operationCandidate(quoted, s.CanvasID, revision))
	if err != nil {
		return domain.CallResult{}, err
	}
	return b.submitCreationProposal(ctx, tx, s, key, in.Grant, candidate, revision, quoted.ModelVersion.String(), quoted.Quote.QuoteMicros, quoted.AuthorizedMicros, []uuid.UUID{requested.OperationID})
}

func (b *Boundary) submitCreationProposal(ctx context.Context, tx *gorm.DB, scope domain.Scope, key uuid.UUID, grant domain.Grant, candidate json.RawMessage, revision int64, priceVersion string, amount, authorized int64, operations []uuid.UUID) (domain.CallResult, error) {
	reasons, err := generationReminders(ctx, tx, scope, grant.RootRunID, operations, authorized)
	if err != nil {
		return domain.CallResult{}, err
	}
	if len(reasons) > 0 {
		var snapshot map[string]json.RawMessage
		if err := json.Unmarshal(candidate, &snapshot); err != nil {
			return domain.CallResult{}, err
		}
		snapshot["reminder_reasons"], err = json.Marshal(reasons)
		if err != nil {
			return domain.CallResult{}, err
		}
		candidate, err = json.Marshal(snapshot)
		if err != nil {
			return domain.CallResult{}, err
		}
	}
	proposal, err := b.Store.ProposeInTransaction(tx, domain.ProposalInput{Grant: grant, RequestID: uuid.NewSHA1(key, []byte("proposal")), CandidateHash: domain.Hash(candidate), CanvasRevision: revision, PriceVersion: priceVersion, BudgetMicros: authorized, Candidate: candidate})
	if err != nil {
		return domain.CallResult{}, err
	}
	result, err := json.Marshal(map[string]any{"proposal_id": proposal.ProposalID, "root_run_id": proposal.RootRunID, "candidate_hash": proposal.CandidateHash, "authorization_revision": proposal.AuthorizationRevision, "candidate": proposal.Candidate, "canvas_revision": proposal.CanvasRevision, "price_version": proposal.PriceVersion, "quote_micros": amount, "budget_micros": proposal.BudgetMicros, "control": map[string]bool{"terminate": true}})
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: result}, err
}
