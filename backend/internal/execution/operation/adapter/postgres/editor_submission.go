package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func (s *Store) lockEditorOwner(ctx context.Context, tx *gorm.DB, a identityapp.Principal, p uuid.UUID, owner promptdomain.InputOwner) (application.SubmissionCurrent, error) {
	var out application.SubmissionCurrent
	if s.editorInputs == nil || !owner.Valid() {
		return out, application.ErrInvalidFreeQuote
	}
	if err := tx.Table("operation.prompt_submission_slot").
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(map[string]any{
			"actor_id":   a.ID,
			"project_id": p,
			"owner_key":  owner.Key(),
		}).Error; err != nil {
		return out, err
	}
	var slot struct {
		Epoch        int64
		SubmissionID *uuid.UUID
	}
	if err := tx.Table("operation.prompt_submission_slot").
		Select("epoch, submission_id").
		Where("actor_id = ? AND project_id = ? AND owner_key = ?", a.ID, p, owner.Key()).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&slot).Error; err != nil {
		return out, err
	}
	if err := s.editorInputs(tx).AuthorizeInputOwner(ctx, a, p, owner); err != nil {
		return out, err
	}
	out.Epoch = slot.Epoch
	if slot.SubmissionID != nil {
		sub, err := readEditorSubmission(tx, a, p, *slot.SubmissionID)
		if err != nil {
			return out, err
		}
		out.Submission = &sub
	}
	return out, nil
}
func readEditorSubmission(tx *gorm.DB, a identityapp.Principal, p, id uuid.UUID) (application.Submission, error) {
	var row struct {
		ID, OperationID, ConfirmKey  uuid.UUID
		Epoch                        int64
		InputSource, Snapshot, Quote []byte
		State                        string
	}
	r := tx.Table("operation.prompt_submission").
		Select("id, operation_id, confirm_key, epoch, input_source, snapshot, quote, state").
		Where("id = ? AND actor_id = ? AND project_id = ?", id, a.ID, p).
		Scan(&row)
	if r.Error != nil {
		return application.Submission{}, r.Error
	}
	if r.RowsAffected != 1 {
		return application.Submission{}, ErrNotFound
	}
	out := application.Submission{ID: row.ID, Epoch: row.Epoch, OperationID: row.OperationID, ConfirmKey: row.ConfirmKey, State: row.State}
	if err := json.Unmarshal(row.InputSource, &out.InputSource); err != nil {
		return out, err
	}
	if err := json.Unmarshal(row.Snapshot, &out.Draft); err != nil {
		return out, err
	}
	var quote application.CreateFreeQuoteResult
	if err := json.Unmarshal(row.Quote, &quote); err != nil {
		return out, err
	}
	out.Quote = &application.EditorQuote{QuoteDetail: quote.QuoteDetail, CompilerVersion: quote.CompilerVersion, ReferenceMapping: quote.ReferenceMapping, QuoteMicros: quote.QuoteMicros, AvailableMicros: quote.AvailableMicros, FinalPrompt: quote.FinalPrompt, ExpiresAt: quote.ExpiresAt, Confirmable: quote.Confirmable}
	return out, nil
}

// CurrentSubmission discovers the current private slot without relying on browser state.
func (s *Store) CurrentSubmission(ctx context.Context, a identityapp.Principal, p uuid.UUID, owner promptdomain.InputOwner) (application.SubmissionCurrent, error) {
	var out application.SubmissionCurrent
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, a, p, true); err != nil {
			return err
		}
		var err error
		out, err = s.lockEditorOwner(ctx, tx, a, p, owner)
		return err
	})
	return out, err
}
func recordEditorSubmission(tx *gorm.DB, a identityapp.Principal, p uuid.UUID, source promptdomain.InputSource, epoch int64, input promptapp.InputSnapshot, result *application.CreateFreeQuoteResult) error {
	if epoch >= math.MaxInt64-1 {
		return application.ErrSubmissionEpoch
	}
	id, key := uuid.New(), uuid.New()
	draft, targetContentVersion := input.Draft, input.TargetContentVersion
	result.SubmissionID = &id
	result.ConfirmKey = &key
	result.SubmissionEpoch = epoch + 1
	result.EditorDraft = &draft
	result.CompilerVersion = promptdomain.CompilerVersion
	if (source.Kind == "canvas_input") != (targetContentVersion != nil) || (targetContentVersion != nil && *targetContentVersion <= 0) {
		return fmt.Errorf("freeze canvas result target: %w", ErrUnavailable)
	}
	rawSource, err := json.Marshal(source)
	if err != nil {
		return err
	}
	rawDraft, err := json.Marshal(draft)
	if err != nil {
		return err
	}
	rawQuote, err := json.Marshal(result)
	if err != nil {
		return err
	}
	if err := tx.Table("operation.prompt_submission").Create(map[string]any{
		"id":                     id,
		"actor_id":               a.ID,
		"project_id":             p,
		"owner_key":              source.Owner().Key(),
		"epoch":                  epoch + 1,
		"operation_id":           result.OperationID,
		"confirm_key":            key,
		"input_source":           platformdb.JSONB(rawSource),
		"snapshot":               platformdb.JSONB(rawDraft),
		"quote":                  platformdb.JSONB(rawQuote),
		"state":                  "quoted",
		"target_content_version": targetContentVersion,
	}).Error; err != nil {
		return err
	}
	return tx.Table("operation.prompt_submission_slot").
		Where("actor_id = ? AND project_id = ? AND owner_key = ?", a.ID, p, source.Owner().Key()).
		Updates(map[string]any{
			"epoch":         epoch + 1,
			"submission_id": id,
		}).Error
}
func (s *Store) compileEditorInput(ctx context.Context, tx *gorm.DB, input application.CreateFreeQuoteInput, d promptdomain.Draft) (application.CreateFreeQuoteInput, []promptdomain.ReferenceMapping, error) {
	if d.ModelVersion == nil || d.Mode == nil {
		return input, nil, application.ErrFreeQuoteInputNotReady
	}
	version, err := uuid.Parse(*d.ModelVersion)
	if err != nil {
		return input, nil, application.ErrFreeQuoteInputNotReady
	}
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return input, nil, err
	}
	model, err := selection.LockEditorQuoteModel(ctx, version)
	if errors.Is(err, catalogapp.ErrModelSourceUnavailable) {
		return input, nil, application.ErrFreeQuoteModelMissing
	}
	if err != nil {
		return input, nil, err
	}
	if d.CinemaKit != nil && !d.CinemaKit.Supports(model.Capability) {
		return input, nil, application.ErrFreeQuoteInputNotReady
	}
	compiled, err := d.Compile()
	if err != nil {
		return input, nil, err
	}
	params := map[string]any{}
	for k, v := range d.Params {
		if k != "output_count" {
			params[k] = v
		}
	}
	count := float64(1)
	if v, ok := d.Params["output_count"]; ok {
		var valid bool
		count, valid = v.(float64)
		if !valid || math.Trunc(count) != count || count < 1 || count > 8 {
			return input, nil, application.ErrFreeQuoteInputNotReady
		}
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return input, nil, err
	}
	prepared := application.FreeQuoteItemInput{ModelKey: model.Key, Capability: model.Capability, Mode: *d.Mode, Prompt: compiled.Prompt, Params: raw, OutputCount: int32(count), ForceRegenerate: input.ForceRegenerate}
	for _, m := range compiled.Media {
		id, err := uuid.Parse(m.SourceID)
		if err != nil {
			return input, nil, promptdomain.ErrReferenceUnavailable
		}
		media := application.FreeQuoteMediaInput{Role: m.Role, MediaAssetID: id}
		if m.BindingID != "" {
			binding, err := uuid.Parse(m.BindingID)
			if err != nil || binding == uuid.Nil {
				return input, nil, promptdomain.ErrReferenceUnavailable
			}
			media.SubjectBindingID = &binding
		}
		prepared.MediaInputs = append(prepared.MediaInputs, media)
	}
	input.FreeQuoteItemInput = prepared
	return input, compiled.Mapping, nil
}

// lockEditorConfirmation serializes confirmation with discard and validates the current saved intent.
func (s *Store) lockEditorConfirmation(ctx context.Context, tx *gorm.DB, a identityapp.Principal, input application.ConfirmSingleQuoteInput) (*uuid.UUID, error) {
	var identity struct{ ID uuid.UUID }
	r := tx.Table("operation.prompt_submission").
		Select("id").
		Where("operation_id = ?", input.OperationID).
		Scan(&identity)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected == 0 {
		return nil, nil
	}
	id := identity.ID
	sub, err := readEditorSubmission(tx, a, input.ProjectID, id)
	if err != nil {
		return nil, err
	}
	if !sub.InputSource.Valid() {
		return nil, application.ErrInvalidFreeQuote
	}
	current, err := s.lockEditorOwner(ctx, tx, a, input.ProjectID, sub.InputSource.Owner())
	if err != nil {
		return nil, err
	}
	if input.RequestID != sub.ConfirmKey.String() || current.Submission == nil || current.Submission.ID != id || current.Submission.State != "quoted" {
		return nil, application.ErrSubmissionEpoch
	}
	if _, err := s.editorInputs(tx).ReadConfirmationInput(ctx, a, input.ProjectID, sub.InputSource); err != nil {
		return nil, err
	}
	return &id, nil
}

// ResolveSubmission serializes explicit closing with quote confirmation.
func (s *Store) ResolveSubmission(ctx context.Context, a identityapp.Principal, in application.SubmissionResolution) (application.SubmissionCurrent, error) {
	var out application.SubmissionCurrent
	if in.Key == uuid.Nil || in.ID == uuid.Nil || in.ExpectedEpoch < 1 || (in.Action != "acknowledge_result" && in.Action != "discard_quote") {
		return out, application.ErrInvalidFreeQuote
	}
	raw, _ := json.Marshal(in)
	hash := sha256.Sum256(raw)
	fingerprint := hex.EncodeToString(hash[:])
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, a, in.ProjectID, true); err != nil {
			return err
		}
		if err := advisoryLockPair(tx, 69360, a.ID.String()+":"+in.Key.String()); err != nil {
			return err
		}
		sub, err := readEditorSubmission(tx, a, in.ProjectID, in.ID)
		if err != nil {
			return err
		}
		if !sub.InputSource.Valid() {
			return application.ErrInvalidFreeQuote
		}
		current, err := s.lockEditorOwner(ctx, tx, a, in.ProjectID, sub.InputSource.Owner())
		if err != nil {
			return err
		}
		var receipt struct {
			RequestHash string
			Response    []byte
		}
		r := tx.Table("operation.prompt_resolution_receipt").
			Select("request_hash, response").
			Where("actor_id = ? AND request_key = ?", a.ID, in.Key).
			Scan(&receipt)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected > 0 {
			if receipt.RequestHash != fingerprint {
				return application.ErrQuoteKeyReused
			}
			return json.Unmarshal(receipt.Response, &out)
		}
		if current.Epoch != in.ExpectedEpoch || current.Submission == nil || current.Submission.ID != in.ID {
			return application.ErrSubmissionEpoch
		}
		var op struct {
			Status        string
			ReservationID *uuid.UUID
		}
		r = tx.Table("operation.operation").
			Select("status, reservation_id").
			Where("id = ?", sub.OperationID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&op)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return ErrNotFound
		}
		if in.Action == "discard_quote" {
			if op.ReservationID != nil || current.Submission.State == "accepted" {
				return application.ErrSubmissionAccepted
			}
			if op.Status != "quoted" && op.Status != "expired" {
				return application.ErrSubmissionEpoch
			}
			if err := tx.Table("operation.operation").
				Where("id = ?", sub.OperationID).
				Updates(map[string]any{
					"status":       "expired",
					"failure_code": "quote_discarded",
					"update_time":  gorm.Expr("now()"),
				}).Error; err != nil {
				return err
			}
		} else if op.ReservationID == nil && op.Status != "expired" {
			return application.ErrSubmissionUnresolved
		}
		if current.Epoch >= math.MaxInt64-1 {
			return application.ErrSubmissionEpoch
		}
		if err := tx.Table("operation.prompt_submission").
			Where("id = ?", in.ID).
			Updates(map[string]any{
				"state":      "closed",
				"resolution": in.Action,
			}).Error; err != nil {
			return err
		}
		out.Epoch = current.Epoch + 1
		if err := tx.Table("operation.prompt_submission_slot").
			Where("actor_id = ? AND project_id = ? AND owner_key = ?", a.ID, in.ProjectID, sub.InputSource.Owner().Key()).
			Updates(map[string]any{
				"epoch":         out.Epoch,
				"submission_id": nil,
			}).Error; err != nil {
			return err
		}
		body, err := json.Marshal(out)
		if err != nil {
			return fmt.Errorf("encode submission resolution: %w", err)
		}
		return tx.Table("operation.prompt_resolution_receipt").Create(map[string]any{
			"actor_id":     a.ID,
			"request_key":  in.Key,
			"request_hash": fingerprint,
			"response":     platformdb.JSONB(body),
		}).Error
	})
	return out, err
}
