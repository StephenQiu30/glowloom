package aigateway

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// QuoteCanvasSource is the canvas revision frozen by the creation quote.
type QuoteCanvasSource struct {
	CanvasID uuid.UUID `json:"canvas_id"`
	NodeID   uuid.UUID `json:"node_id"`
	Revision int64     `json:"revision"`
}

// approvalTerms reads the original release and amounts. The run authorizes the
// ceiling, while admission reserves only the quoted amount in the wallet.
func approvalTerms(raw []byte, reservedMicros int64) (uuid.UUID, int64, error) {
	var call domain.Call
	if json.Unmarshal(raw, &call) != nil || call.Model.VersionID() == uuid.Nil {
		return uuid.Nil, 0, domain.ErrInvalid
	}
	authorized, err := call.AuthorizedCredits()
	if err != nil {
		return uuid.Nil, 0, err
	}
	held, err := call.ReservationCredits()
	if err != nil || held*billing.MicrosPerCredit != reservedMicros {
		return uuid.Nil, 0, domain.ErrConflict
	}
	return call.Model.VersionID(), authorized * billing.MicrosPerCredit, nil
}

// PendingCreationQuote contains the original presentation and pins used for approval.
type PendingCreationQuote struct {
	Quote            operation.CreateFreeQuoteResult
	AuthorizedMicros int64
	ModelVersion     uuid.UUID
	ConfirmKey       uuid.UUID
	Source           QuoteCanvasSource
}

// LockPendingCreationQuote reads the caller's pending quote under the creation
// share lock. The caller keeps the transaction open through approval validation.
func LockPendingCreationQuote(ctx context.Context, tx *gorm.DB, actor identity.Principal, project, run, id uuid.UUID, origin string) (PendingCreationQuote, error) {
	var row struct {
		Presentation, Source, SelectedReferences []byte
		State                                    string
		ConfirmKey                               uuid.UUID
		Contract                                 []byte
	}
	read := tx.WithContext(ctx).Table("ai.creation AS c").
		Select("c.presentation, c.source, c.state, c.confirm_key, q.contract->'Raw'->'references' AS selected_references, q.contract").
		Joins("JOIN ai.quote q ON q.id = c.id").
		Where("c.id = ? AND c.scope_id = ? AND c.project_id = ? AND c.actor_id = ?", id, actor.ScopeID, project, actor.ID).
		Where("q.contract->>'Run' = ? AND q.contract->>'Origin' = ?", run.String(), origin).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "c"}}).Scan(&row)
	if read.Error != nil {
		return PendingCreationQuote{}, read.Error
	}
	if read.RowsAffected != 1 {
		return PendingCreationQuote{}, domain.ErrForbidden
	}
	out := PendingCreationQuote{ConfirmKey: row.ConfirmKey}
	if json.Unmarshal(row.Presentation, &out.Quote) != nil || json.Unmarshal(row.Source, &out.Source) != nil {
		return PendingCreationQuote{}, domain.ErrInvalid
	}
	var err error
	out.ModelVersion, out.AuthorizedMicros, err = approvalTerms(row.Contract, out.Quote.QuoteMicros)
	if err != nil {
		return PendingCreationQuote{}, err
	}
	if row.State != "quoted" || !out.Quote.ExpiresAt.After(time.Now()) {
		return PendingCreationQuote{}, domain.ErrConflict
	}
	if err := verifySelectedRevisions(ctx, tx, actor, project, row.SelectedReferences); err != nil {
		return PendingCreationQuote{}, err
	}
	return out, nil
}

// CreationBatchQuoteItem contains the immutable inputs for one ordered batch item.
type CreationBatchQuoteItem struct {
	OperationID      uuid.UUID
	ModelKey, Mode   string
	FinalPrompt      string
	QuoteMicros      int64
	PriceVersion     uuid.UUID `gorm:"-"`
	AuthorizedMicros int64     `gorm:"-"`
	InputHash        string
	CanvasID, NodeID *uuid.UUID
	ExpiresAt        time.Time
	MediaParams      []byte
	MaxTokens        int64
	Source           QuoteCanvasSource `gorm:"-"`
}

// ReadCreationBatchQuotes returns the complete pending batch in its original order.
func ReadCreationBatchQuotes(ctx context.Context, tx *gorm.DB, actor identity.Principal, project, run, batchID uuid.UUID, origin string) ([]CreationBatchQuoteItem, error) {
	var rows []struct {
		CreationBatchQuoteItem                   `gorm:"embedded"`
		Count                                    int
		Available                                bool
		SourceJSON, SelectedReferences, Contract []byte
	}
	err := tx.WithContext(ctx).
		Table("ai.batch AS b").
		Select(`c.id AS operation_id, q.contract->'Model'->>'name' AS model_key,
			b.response->'items'->((i.ord-1)::int)->>'mode' AS mode, c.presentation->>'final_prompt' AS final_prompt,
			(c.presentation->>'QuoteMicros')::bigint AS quote_micros, q.contract,
			q.input_hash, (c.source->>'canvas_id')::uuid AS canvas_id, (c.source->>'node_id')::uuid AS node_id, q.expires_at,
			q.contract#>'{Raw,params}' AS media_params, c.source AS source_json,
			q.contract#>'{Raw,references}' AS selected_references,
			COALESCE(q.contract#>>'{Raw,max_tokens}', q.contract#>>'{Raw,max_completion_tokens}', q.contract#>>'{Raw,max_output_tokens}', '0')::bigint AS max_tokens,
			jsonb_array_length(b.quotes) AS count, (c.state = 'quoted' AND q.expires_at > clock_timestamp()) AS available`).
		Joins("CROSS JOIN LATERAL jsonb_array_elements_text(b.quotes) WITH ORDINALITY AS i(id, ord)").
		Joins("JOIN ai.creation AS c ON c.id = i.id::uuid").
		Joins("JOIN ai.quote AS q ON q.id = c.id").
		Where("b.id = ? AND b.scope_id = ? AND b.project_id = ? AND b.actor_id = ?", batchID, actor.ScopeID, project, actor.ID).
		Where("(c.scope_id, c.project_id, c.actor_id) = (b.scope_id, b.project_id, b.actor_id)").
		Where("q.contract->>'Run' = ? AND q.contract->>'Origin' = ?", run.String(), origin).
		Order("i.ord").
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 || len(rows) != rows[0].Count {
		return nil, domain.ErrForbidden
	}
	items := make([]CreationBatchQuoteItem, len(rows))
	for i, row := range rows {
		if !row.Available {
			return nil, domain.ErrConflict
		}
		if err := verifySelectedRevisions(ctx, tx, actor, project, row.SelectedReferences); err != nil {
			return nil, err
		}
		item := row.CreationBatchQuoteItem
		item.PriceVersion, item.AuthorizedMicros, err = approvalTerms(row.Contract, item.QuoteMicros)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(row.SourceJSON, &item.Source); err != nil {
			return nil, domain.ErrInvalid
		}
		items[i] = item
	}
	return items, nil
}
