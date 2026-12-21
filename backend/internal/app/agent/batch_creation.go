package agent

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"regexp"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
)

const (
	batchQuoteTool     = "operation_batch_quote"
	batchProposeTool   = "operation_batch_propose"
	batchConfirmTool   = "operation_batch_confirm"
	operationBatchKind = "operation_batch"
)

type batchQuoteInput struct {
	Items []quoteInput `json:"items"`
}

// Public proposal fields are projected from the gateway's normalized quote.
// Raw provider parameters and resolved media references stay inside the gateway.
type batchParams struct {
	Size            string `json:"size,omitempty"`
	Resolution      string `json:"resolution,omitempty"`
	Quality         string `json:"quality,omitempty"`
	AspectRatio     string `json:"aspect_ratio,omitempty"`
	DurationSeconds int64  `json:"duration_seconds,omitempty"`
	DurationMS      int64  `json:"duration_ms,omitempty"`
	Width           int64  `json:"width,omitempty"`
	Height          int64  `json:"height,omitempty"`
	MaxTokens       int64  `json:"max_tokens,omitempty"`
}

var displayGeometry = regexp.MustCompile(`^[\p{L}0-9][\p{L}0-9. ×*:_-]{0,31}$`)

func displayBatchParams(raw []byte, maxTokens int64, mediaPreferences bool) (*batchParams, error) {
	var fields map[string]json.RawMessage
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &fields); err != nil {
			return nil, err
		}
	}
	label := func(names ...string) string {
		for _, name := range names {
			var value string
			if json.Unmarshal(fields[name], &value) == nil && displayGeometry.MatchString(value) {
				return value
			}
		}
		return ""
	}
	integer := func(names ...string) int64 {
		for _, name := range names {
			var value int64
			if json.Unmarshal(fields[name], &value) == nil && value > 0 {
				return value
			}
		}
		return 0
	}
	params := batchParams{
		Size:            label("size", "image_size"),
		Resolution:      label("resolution"),
		AspectRatio:     label("aspect_ratio", "ratio"),
		DurationSeconds: integer("duration_seconds", "duration"),
		DurationMS:      integer("duration_ms"),
		Width:           integer("width"),
		Height:          integer("height"),
		MaxTokens:       maxTokens,
	}
	// Earlier proposals keep their original public projection during confirmation.
	if mediaPreferences {
		params.Resolution = label("resolution", "output_resolution")
		params.Quality = label("quality")
	}
	if params == (batchParams{}) {
		return nil, nil
	}
	return &params, nil
}

type batchItem struct {
	CharacterTitle   string                `json:"character_title,omitempty"`
	Character        *app.TurnaroundTarget `json:"character_turnaround,omitempty"`
	DraftShotID      *uuid.UUID            `json:"draft_shot_id,omitempty"`
	DraftShotTitle   string                `json:"draft_shot_title,omitempty"`
	OperationID      uuid.UUID             `json:"operation_id"`
	ModelKey         string                `json:"model_key"`
	Mode             string                `json:"mode"`
	FinalPrompt      string                `json:"final_prompt"`
	QuoteMicros      int64                 `json:"quote_micros"`
	AuthorizedMicros int64                 `json:"authorized_micros,omitempty"`
	PriceVersion     uuid.UUID             `json:"price_version"`
	InputHash        string                `json:"input_hash"`
	CanvasID         *uuid.UUID            `json:"canvas_id,omitempty"`
	NodeID           *uuid.UUID            `json:"node_id,omitempty"`
	Params           *batchParams          `json:"params,omitempty" gorm:"-"`
	CanvasRevision   int64                 `json:"canvas_revision"`
	ExpiresAt        time.Time             `json:"expires_at"`
}

type batchCandidate struct {
	Kind             string      `json:"kind"`
	BatchID          uuid.UUID   `json:"batch_id"`
	Items            []batchItem `json:"items"`
	QuoteUnit        string      `json:"quote_unit,omitempty"`
	TotalMicros      int64       `json:"total_micros"`
	AuthorizedMicros int64       `json:"authorized_micros,omitempty"`
	CanvasRevision   int64       `json:"canvas_revision"`
	ReminderReasons  []string    `json:"reminder_reasons,omitempty"`
}

// Earlier fixed-price proposals only recorded the amount held.
func (c batchCandidate) spendingLimit() int64 {
	return max(c.TotalMicros, c.AuthorizedMicros)
}

func (b *Boundary) quoteBatch(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var input batchQuoteInput
	if err := decode(in.Input, &input); err != nil {
		return domain.CallResult{}, err
	}
	for _, item := range input.Items {
		// A follow-up binds one selected image to a fresh individual quote.
		if item.hasResultReference() {
			return domain.CallResult{}, domain.ErrInvalid
		}
	}
	items, err := b.gatewayItems(ctx, tx, s, in.Grant.RootRunID, input.Items)
	if err != nil {
		return domain.CallResult{}, err
	}
	creation, err := b.gatewayCreation(tx, in.Grant.RootRunID)
	if err != nil {
		return domain.CallResult{}, err
	}
	quote, err := creation.BatchQuote(ctx, app.Principal(s), s.ProjectID, key.String(), items)
	if err != nil {
		return domain.CallResult{}, businessError(err)
	}
	raw, err := json.Marshal(quote)
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}

// The gateway owns the ordered list, frozen contract and maximum price. All
// source revisions are checked again when approving and admitting the batch.
func (v proposalValidator) readBatchCandidate(ctx context.Context, s domain.Scope, run, id uuid.UUID) (batchCandidate, error) {
	tx := v.tx
	revisions := make(map[uuid.UUID]int64)
	out := batchCandidate{Kind: operationBatchKind, BatchID: id, QuoteUnit: "credits"}
	if id == uuid.Nil || run == uuid.Nil {
		return out, domain.ErrInvalid
	}
	rows, err := aigateway.ReadCreationBatchQuotes(ctx, tx, app.Principal(s), s.ProjectID, run, id, creationOrigin)
	if err != nil {
		return out, businessError(err)
	}
	preferences, err := pg.ReadRunMediaPreferences(ctx, tx, run)
	if err != nil {
		return out, err
	}
	var ceiling int64
	for _, row := range rows {
		item := batchItem{
			OperationID: row.OperationID, ModelKey: row.ModelKey, Mode: row.Mode, FinalPrompt: row.FinalPrompt,
			QuoteMicros: row.QuoteMicros, PriceVersion: row.PriceVersion, InputHash: row.InputHash,
			CanvasID: row.CanvasID, NodeID: row.NodeID, ExpiresAt: row.ExpiresAt,
		}
		if row.AuthorizedMicros < item.QuoteMicros || item.QuoteMicros < 0 || ceiling > math.MaxInt64-row.AuthorizedMicros {
			return out, domain.ErrConflict
		}
		ceiling += row.AuthorizedMicros
		if row.AuthorizedMicros > item.QuoteMicros {
			item.AuthorizedMicros = row.AuthorizedMicros
		}
		if s.CanvasID != nil && item.CanvasID != nil && *s.CanvasID != *item.CanvasID {
			return out, domain.ErrNotFound
		}
		revision, err := v.quoteRevision(ctx, s, row.Source, revisions)
		if err != nil {
			return out, err
		}
		if s.CanvasID != nil {
			out.CanvasRevision = revision
		}
		if item.CanvasID == nil {
			item.CanvasID = s.CanvasID
		}
		item.Params, err = displayBatchParams(row.MediaParams, row.MaxTokens, len(preferences) > 0)
		if err != nil {
			return out, err
		}
		item.CanvasRevision = revision
		item.ExpiresAt = item.ExpiresAt.UTC()
		out.Items = append(out.Items, item)
		out.TotalMicros += item.QuoteMicros
	}
	if ceiling > out.TotalMicros {
		out.AuthorizedMicros = ceiling
	}
	if err := v.bindTurnaroundSelection(ctx, s, run, out.Items); err != nil {
		return batchCandidate{}, err
	}
	if err := v.bindShotSelection(ctx, s, run, out.Items); err != nil {
		return batchCandidate{}, err
	}
	return out, nil
}

func (v proposalValidator) validateBatch(ctx context.Context, s domain.Scope, p domain.ProposalInput) (batchCandidate, error) {
	var frozen batchCandidate
	if err := decode(p.Candidate, &frozen); err != nil {
		return frozen, err
	}
	if v.gateway == nil {
		return frozen, domain.ErrUnavailable
	}
	current, err := v.readBatchCandidate(ctx, s, p.Grant.RootRunID, frozen.BatchID)
	if err != nil {
		return frozen, err
	}
	// Older fixed-price candidates predate the presentation unit. Their
	// amounts and identities must still agree with the original contract.
	if frozen.QuoteUnit == "" && current.AuthorizedMicros == 0 {
		frozen.QuoteUnit = current.QuoteUnit
	}
	frozen.ReminderReasons = nil
	if !reflect.DeepEqual(current, frozen) || p.BudgetMicros != current.spendingLimit() || p.CanvasRevision != current.CanvasRevision || p.PriceVersion != current.BatchID.String() {
		return frozen, domain.ErrConflict
	}
	return current, v.checkAvailableCredits(ctx, s, current.TotalMicros)
}

func (b *Boundary) proposeBatch(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var req struct {
		BatchID                uuid.UUID `json:"batch_id"`
		ExpectedCanvasRevision *int64    `json:"expected_canvas_revision,omitempty"`
	}
	if err := decode(in.Input, &req); err != nil {
		return domain.CallResult{}, err
	}
	candidate, err := b.proposalValidator(tx).readBatchCandidate(ctx, s, in.Grant.RootRunID, req.BatchID)
	if err != nil {
		return domain.CallResult{}, err
	}
	if req.ExpectedCanvasRevision != nil && *req.ExpectedCanvasRevision != candidate.CanvasRevision {
		return domain.CallResult{}, domain.ErrConflict
	}
	raw, err := json.Marshal(candidate)
	if err != nil {
		return domain.CallResult{}, err
	}
	operations := make([]uuid.UUID, 0, len(candidate.Items))
	for _, item := range candidate.Items {
		operations = append(operations, item.OperationID)
	}
	return b.submitCreationProposal(ctx, tx, s, key, in.Grant, raw, candidate.CanvasRevision, candidate.BatchID.String(), candidate.TotalMicros, candidate.spendingLimit(), operations)
}

type confirmedBatchItem struct {
	OperationID   uuid.UUID `json:"operation_id"`
	ReservationID uuid.UUID `json:"reservation_id"`
}

func batchConfirmationError(ctx context.Context, tx *gorm.DB, err error, items []batchItem) error {
	ids := make([]uuid.UUID, len(items))
	for i, item := range items {
		ids[i] = item.OperationID
	}
	return confirmationError(ctx, tx, err, ids...)
}

func (b *Boundary) confirmBatch(ctx context.Context, tx *gorm.DB, s domain.Scope, key uuid.UUID, in domain.CallInput) (domain.CallResult, error) {
	var req struct {
		BatchID uuid.UUID `json:"batch_id"`
	}
	if err := decode(in.Input, &req); err != nil {
		return domain.CallResult{}, err
	}
	proposal, err := b.Store.ApprovedProposalInTransaction(tx, in.Grant)
	if err != nil {
		return domain.CallResult{}, err
	}
	var approved struct {
		Kind    string    `json:"kind"`
		BatchID uuid.UUID `json:"batch_id"`
	}
	if json.Unmarshal(proposal.Candidate, &approved) != nil || approved.Kind != operationBatchKind || req.BatchID != approved.BatchID {
		return domain.CallResult{}, domain.ErrBlocked
	}
	if err := pggateway.LockBatchDecision(tx, req.BatchID); err != nil {
		return domain.CallResult{}, err
	}
	candidate, err := (b.proposalValidator(tx)).validateBatch(ctx, s, proposal)
	if err != nil {
		// validateBatch returns the frozen items when revalidation fails.
		return domain.CallResult{}, batchConfirmationError(ctx, tx, err, candidate.Items)
	}
	if candidate.spendingLimit() > in.MaxMicros {
		return domain.CallResult{}, domain.ErrBudget
	}
	creation, err := b.gatewayCreation(tx, in.Grant.RootRunID)
	if err != nil {
		return domain.CallResult{}, err
	}
	raw, err := creation.ConfirmBatch(ctx, app.Principal(s), s.ProjectID, req.BatchID, key.String(), nil)
	if err != nil {
		return domain.CallResult{}, batchConfirmationError(ctx, tx, err, candidate.Items)
	}
	var result struct {
		BatchID          uuid.UUID            `json:"batch_id"`
		Items            []confirmedBatchItem `json:"items"`
		ConfirmedCount   int                  `json:"confirmed_count"`
		QuoteTotalMicros int64                `json:"quote_total_micros"`
		BudgetRevision   int64                `json:"budget_revision"`
	}
	if json.Unmarshal(raw, &result) != nil || len(result.Items) != len(candidate.Items) || result.ConfirmedCount != len(candidate.Items) || result.QuoteTotalMicros != candidate.TotalMicros {
		return domain.CallResult{}, domain.ErrConflict
	}
	result.BatchID = req.BatchID
	for i, item := range candidate.Items {
		if result.Items[i].OperationID != item.OperationID {
			return domain.CallResult{}, domain.ErrConflict
		}
		result.Items[i].ReservationID = item.OperationID
		// Each queued operation has its own asynchronous settlement, even when
		// several were approved in the same decision and committed together.
		child := in
		child.Input, _ = json.Marshal(result.Items[i])
		child.Call.InputHash = domain.Hash(child.Input)
		child.Call.CallID = uuid.NewSHA1(key, item.OperationID[:]).String()
		child.MaxMicros = max(item.QuoteMicros, item.AuthorizedMicros)
		_, err = b.Store.ExecuteAtomicToolInTransaction(tx, "operation_batch_item", child, func(inner *gorm.DB, _ domain.Scope, receipt uuid.UUID) (domain.CallResult, error) {
			return domain.CallResult{Status: domain.CallStatusCompleted, Result: child.Input}, BindOperationCostInTransaction(inner, receipt, item.OperationID)
		})
		if err != nil {
			return domain.CallResult{}, err
		}
	}
	raw, err = json.Marshal(result)
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}
