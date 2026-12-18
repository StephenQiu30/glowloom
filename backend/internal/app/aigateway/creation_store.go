package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Creation is a caller of the new gateway; it owns saved editor intent, never money.
type Creation struct {
	Runtime         *Runtime
	Authorize       pg.Authority
	CanvasBindings  CanvasBindingReader
	DirectAdmission DirectCreationAdmission
	Run             uuid.UUID
	Origin          string
	RunLimit        pg.RunLimit
	Permit          pg.WorkerPermit
}

func (c Creation) origin() string {
	if c.Origin != "" {
		return c.Origin
	}
	return "creation"
}
func (c Creation) auth() pg.Authority {
	if c.Authorize != nil {
		return c.Authorize
	}
	return Authority
}
func (c Creation) store(tx *gorm.DB, a identity.Principal) *pg.Store {
	return pg.New(tx, a, c.auth()).WithPlanner(c.Runtime.Provider).WithRunLimit(c.RunLimit).WithWorkerPermit(c.Permit)
}

func (c Creation) prepare(ctx context.Context, model domain.Model, a identity.Principal, project uuid.UUID, key string, raw json.RawMessage) (domain.Call, error) {
	meter := c.Runtime.VideoTokenMeter
	if meter == nil {
		return application.Prepare(model, a.ID, a.ScopeID, project, c.Run, key, c.origin(), raw)
	}
	return application.PrepareWithVideoMeter(model, a.ID, a.ScopeID, project, c.Run, key, c.origin(), raw, func(terms domain.VideoTokenTerms) (int64, error) {
		return meter(ctx, terms)
	})
}

func canonical(v any) []byte {
	raw, _ := json.Marshal(v)
	normalized, err := domain.CanonicalJSON(raw)
	if err != nil {
		return nil
	}
	return normalized
}

type creationRow = pg.Creation

// Each confirmation, including a replay or an empty batch selection, uses the
// same execution authority that issued all of its immutable quotes.
func (c Creation) checkQuoteOwner(tx *gorm.DB, ids []uuid.UUID) error {
	matched, err := pg.QuotesMatchRun(tx.Statement.Context, tx, ids, c.Run, c.origin())
	if err != nil {
		return err
	}
	if !matched {
		return domain.ErrForbidden
	}
	return nil
}

// Quote freezes the approved sale and source, without creating a hold or task wakeup.
func (c Creation) Quote(ctx context.Context, a identity.Principal, p uuid.UUID, key string, in operationhttp.QuoteItemRequest) (operation.CreateFreeQuoteResult, error) {
	var out operation.CreateFreeQuoteResult
	if p == uuid.Nil || key == "" || len(key) > 120 {
		return out, domain.ErrInvalid
	}
	fingerprint := domain.Digest(canonical(in))
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		if err := pg.LockCreationRequest(ctx, tx, a.ScopeID, key); err != nil {
			return err
		}
		prior, found, err := pg.ReadCreationReplay(ctx, tx, a.ScopeID, key)
		if err != nil {
			return err
		}
		if found {
			if prior.InputHash != fingerprint || prior.ActorID != a.ID || prior.ProjectID != p {
				return domain.ErrConflict
			}
			if err := c.checkQuoteOwner(tx, []uuid.UUID{prior.ID}); err != nil {
				return err
			}
			return json.Unmarshal(prior.Presentation, &out)
		}
		epoch := int64(0)
		var owner *string
		if in.InputSource != nil {
			if !in.InputSource.Valid() || in.ExpectedSubmissionEpoch == nil {
				return domain.ErrInvalid
			}
			ownerKey := in.InputSource.Owner().Key()
			owner = &ownerKey
			if err := pg.EnsureCreationSlot(ctx, tx, a.ID, p, ownerKey); err != nil {
				return err
			}
			slot, err := pg.ReadCreationSlot(ctx, tx, a.ID, p, ownerKey, true)
			if err != nil {
				return err
			}
			if slot.Epoch != *in.ExpectedSubmissionEpoch {
				return operation.ErrSubmissionEpoch
			}
			if slot.CreationID != nil {
				return operation.ErrSubmissionUnresolved
			}
			epoch = slot.Epoch + 1
		}
		source, err := c.freezeCreationSource(ctx, tx, a, p, in)
		if err != nil {
			return err
		}
		if in.Source != nil && in.Source.ShotID != nil {
			if !in.Source.Valid() {
				return domain.ErrInvalid
			}
			if err := c.checkStoryboardQuoteInput(tx, p, in); err != nil {
				return err
			}
			prompt, memoryVersion, err := storyboardMemoryPrompt(tx, p, in.Source.ShotID, in.Prompt)
			if err != nil {
				return err
			}
			in.Prompt = prompt
			source = canonical(storyboardQuoteSource{CanvasSource: *in.Source, MemoryVersion: memoryVersion})
		}
		model, raw, editor, err := c.quoteInput(ctx, tx, a, p, in)
		if err != nil {
			return err
		}
		// Freeze both the effective prompt and result target from the same Canvas read.
		if in.InputSource != nil && in.InputSource.Kind == "canvas_input" {
			if editor == nil || editor.TargetContentVersion == nil || *editor.TargetContentVersion < 1 {
				return domain.ErrConflict
			}
			source = canonical(struct {
				*promptdomain.InputSource
				Version string `json:"target_content_version"`
			}{in.InputSource, strconv.FormatInt(*editor.TargetContentVersion, 10)})
		}
		if in.ExpectedModelVersion != uuid.Nil && model.ID != in.ExpectedModelVersion {
			return domain.ErrUnavailable
		}
		call, err := c.prepare(ctx, model, a, p, "creation/"+key, raw)
		if err != nil {
			return err
		}
		quote, err := c.store(tx, a).Quote(ctx, call)
		if err != nil {
			return err
		}
		confirm := uuid.New()
		variable := quote.Call.MediaEstimate != nil && quote.Call.MediaEstimate.Variable
		details := map[string]any{"version": "gateway.v1", "unit": "credits", "exact_credits": strconv.FormatInt(quote.Credits, 10), "model_version": model.ID}
		if variable {
			details["amount_kind"] = "actual_usage"
			if quote.Call.MediaEstimate.Kind == "estimate" {
				details["estimated_credits"] = quote.Credits
			}
			details["unit"] = quote.Call.MediaEstimate.Basis
		} else {
			details["maximum_credits"] = quote.Credits
		}
		if call.EstimatedVideoTokens > 0 {
			price := call.Model.Price
			details["unit"] = "per_million_video_tokens"
			details["currency"] = price.Currency
			var input domain.MediaInput
			if err := json.Unmarshal(call.Raw, &input); err != nil {
				return err
			}
			rate, err := price.VideoUnitPrice(input.VideoUsage(call.EstimatedVideoTokens))
			if err != nil {
				return err
			}
			details["unit_price_micros"] = rate
			details["estimated_tokens"] = call.EstimatedVideoTokens
			if variable {
				details["estimated_tokens"] = json.Number(quote.Call.MediaEstimate.Quantity)
			}
			details["estimated_credits"] = quote.Credits
			if !variable {
				details["max_charge_credits"] = strconv.FormatInt(quote.Credits, 10)
			}
		}
		if tariff := call.Model.Price.MediaTariff; tariff != nil &&
			!variable && (tariff.UsesAuthorizedCeiling() || call.Model.UsesOutputVideoDuration()) {
			details["amount_kind"] = "maximum"
			details["max_charge_credits"] = strconv.FormatInt(quote.Credits, 10)
			details["currency"] = call.Model.Price.Currency
			details["fx_rate_to_cny"] = call.Model.Price.FX
			details["unit"] = "per_image"
			if call.Model.UsesOutputVideoDuration() {
				details["unit"] = "per_second"
				details["unit_quantity"] = tariff.UnitSize
				details["unit_price"] = tariff.UnitPrice
				details["quantity"] = tariff.MaxQuantity
			}
		}
		detail := canonical(details)
		out = operation.CreateFreeQuoteResult{OperationID: quote.ID, QuoteMicros: quote.Credits * 100000, QuoteDetail: detail, AvailableMicros: quote.Available * 100000, ExpiresAt: quote.Expires, Confirmable: quote.Available >= quote.Credits, ConfirmKey: &confirm}
		if editor != nil {
			out.EditorDraft = &editor.Draft
			out.FinalPrompt = editor.Compiled.Prompt
			out.CompilerVersion = promptdomain.CompilerVersion
			out.ReferenceMapping = editor.Compiled.Mapping
			out.SubmissionID = &quote.ID
			out.SubmissionEpoch = epoch
		} else {
			out.FinalPrompt = nativePrompt(model, raw)
		}
		if err := pg.SaveCreation(ctx, tx, pg.Creation{
			ID: quote.ID, ScopeID: a.ScopeID, ProjectID: p, ActorID: a.ID, OwnerKey: owner, Epoch: epoch,
			Source: source, Draft: canonical(out.EditorDraft), Presentation: canonical(out),
			InputHash: fingerprint, Actor: canonical(a), ConfirmKey: confirm,
		}); err != nil {
			return err
		}
		if owner != nil {
			return pg.AssignCreationSlot(ctx, tx, a.ID, p, *owner, quote.ID, epoch)
		}
		return nil
	})
	return out, err
}

// Confirm freezes the single hold and enqueues the original request in one transaction.
func (c Creation) Confirm(ctx context.Context, a identity.Principal, p, id uuid.UUID, key string) (domain.Record, error) {
	var out domain.Record
	if key == "" || len(key) > 160 {
		return out, domain.ErrInvalid
	}
	if c.Runtime.Provider == nil {
		return out, domain.ErrUnavailable
	}
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		if err := pg.LockCreation(ctx, tx, id); err != nil {
			return err
		}
		row, err := pg.ReadCreation(ctx, tx, a.ScopeID, p, id)
		if err != nil {
			return err
		}
		if row.ActorID != a.ID {
			return domain.ErrForbidden
		}
		if err := c.checkQuoteOwner(tx, []uuid.UUID{id}); err != nil {
			return err
		}
		var source storyboardQuoteSource
		decodeErr := json.Unmarshal(row.Source, &source)
		storyboard := source.ShotID != nil || source.ShotRevision != nil
		if storyboard {
			if decodeErr != nil || !source.Valid() || row.OwnerKey != nil {
				return domain.ErrInvalid
			}
			if key != row.ConfirmKey.String() {
				return domain.ErrConflict
			}
			if row.State == "accepted" {
				out, err = c.store(tx, a).Read(ctx, a.ScopeID, id)
				return err
			}
		}
		if row.State == "closed" {
			hasRequest, err := pg.HasRequest(ctx, tx, id)
			if err != nil {
				return err
			}
			if !hasRequest {
				return domain.ErrConflict
			}
			out, err = c.store(tx, a).Read(ctx, a.ScopeID, id)
			return err
		}
		if row.OwnerKey != nil && key != row.ConfirmKey.String() {
			return domain.ErrConflict
		}
		if row.State != "accepted" && row.OwnerKey != nil {
			var source promptdomain.InputSource
			var frozen promptdomain.Draft
			if json.Unmarshal(row.Source, &source) != nil || json.Unmarshal(row.Draft, &frozen) != nil {
				return domain.ErrInvalid
			}
			current, err := c.editorInputs(tx, a.ScopeID).ReadConfirmationInput(ctx, a, p, source)
			if err != nil {
				return err
			}
			if domain.Digest(canonical(current)) != domain.Digest(canonical(frozen)) {
				return domain.ErrConflict
			}
		}
		call, err := c.store(tx, a).LoadQuote(ctx, a.ScopeID, id)
		if err != nil {
			if storyboard && errors.Is(err, domain.ErrInvalid) {
				return operation.ErrQuoteStale
			}
			return err
		}
		if storyboard {
			if err := c.checkStoryboardConfirmation(tx, call, source); err != nil {
				return err
			}
		}
		if row.State != "accepted" {
			if err := c.Runtime.PinMediaOutput(ctx, tx, call); err != nil {
				return err
			}
		}
		call.Deadline = time.Now().Add(15 * time.Minute)
		out, err = c.store(tx, a).Queue(ctx, call)
		if err != nil {
			return err
		}
		if storyboard {
			expired, err := pg.QuoteExpired(ctx, tx, id)
			if err != nil {
				return err
			}
			if expired {
				return operation.ErrQuoteStale
			}
		}
		return pg.AcceptCreation(ctx, tx, id)
	})
	return out, err
}

// Execute consumes one durable claim. A restarted worker can settle a receipt, never resend it.
func (c Creation) Execute(ctx context.Context, job taskruntime.Job) (time.Time, error) {
	id, err := uuid.Parse(job.BusinessID)
	if err != nil {
		return time.Time{}, err
	}
	row, err := pg.ReadCreationWork(ctx, c.Runtime.DB, id)
	if err != nil {
		return time.Now().Add(time.Second), err
	}
	if row.ID == uuid.Nil {
		return time.Time{}, nil
	}
	var a identity.Principal
	if json.Unmarshal(row.Actor, &a) != nil {
		return time.Time{}, domain.ErrInvalid
	}
	store := c.store(c.Runtime.DB, a)
	if a.SessionID == uuid.Nil && c.Authorize == nil {
		store = pg.New(c.Runtime.DB, a, AgentWorkerAuthority(row.WorkerProof)).WithPlanner(c.Runtime.Provider)
	}
	call, err := store.LoadQuote(ctx, row.ScopeID, id)
	if err != nil {
		// Revoked sessions cannot buy a model. The durable ready claim is proof of no send.
		trusted := pg.New(c.Runtime.DB, a, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error { return nil })
		original, err := pg.ReadStoredQuoteContract(ctx, c.Runtime.DB, row.ScopeID, id)
		if err != nil {
			return time.Now().Add(time.Second), err
		}
		if json.Unmarshal(original, &call) != nil {
			return time.Time{}, domain.ErrInvalid
		}
		_, e := trusted.CancelQueued(ctx, call)
		if e != nil && !errors.Is(e, domain.ErrUnknown) {
			return time.Now().Add(time.Second), e
		}
		if errors.Is(e, domain.ErrUnknown) {
			attempt, err := pg.LatestSendingAttempt(ctx, c.Runtime.DB, id)
			if err != nil {
				return time.Now().Add(time.Second), err
			}
			if attempt != uuid.Nil {
				if err := trusted.Unknown(ctx, id, attempt); err != nil {
					return time.Now().Add(time.Second), err
				}
			}
		}
		return time.Time{}, nil
	}
	// The request's persisted deadline is immutable; worker send duration remains bounded.
	call.Deadline, err = pg.ReadRequestDeadline(ctx, c.Runtime.DB, id)
	if err != nil {
		return time.Now().Add(time.Second), err
	}
	d, err := store.ClaimQueued(ctx, call)
	if err != nil {
		if errors.Is(err, domain.ErrUnavailable) {
			_, e := store.CancelQueued(ctx, call)
			return time.Time{}, e
		}
		return time.Now().Add(time.Second), err
	}
	if !d.Send {
		if d.Record.State == "sending" && d.Attempt != uuid.Nil {
			if err := store.Unknown(ctx, id, d.Attempt); err != nil {
				return time.Now().Add(time.Second), err
			}
		}
		if d.Record.State == "received" {
			_, err = store.Settle(ctx, id)
			if errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget) {
				return time.Time{}, nil
			}
			if err != nil {
				return time.Now().Add(time.Second), err
			}
		}
		return time.Time{}, nil
	}
	_, err = application.New(store, c.Runtime.Provider).ExecuteDispatch(ctx, d, nil)
	if errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget) {
		return time.Time{}, nil
	}
	if err != nil && !errors.Is(err, domain.ErrUnknown) && !errors.Is(err, domain.ErrUnavailable) {
		return time.Now().Add(time.Second), err
	}
	return time.Time{}, nil
}
