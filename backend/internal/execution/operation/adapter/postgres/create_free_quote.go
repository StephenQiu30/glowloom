package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CreateFreeQuote keeps the current project, catalog and quote snapshot in one
// transaction. The amount is an estimate; confirmation locks and rechecks the
// mutable facts and budget before reserving any money.
func (s *Store) CreateFreeQuote(ctx context.Context, actor identityapp.Principal, input application.CreateFreeQuoteInput) (application.CreateFreeQuoteResult, error) {
	if s == nil || s.db == nil {
		return application.CreateFreeQuoteResult{}, ErrUnavailable
	}
	if len(input.Params) == 0 && input.InputSource == nil {
		input.Params = json.RawMessage(`{}`)
	}
	if err := input.Validate(); err != nil {
		return application.CreateFreeQuoteResult{}, err
	}
	requestID := uuid.MustParse(input.RequestID)
	fingerprint, err := quoteRequestFingerprint(input)
	if err != nil {
		return application.CreateFreeQuoteResult{}, err
	}
	var result application.CreateFreeQuoteResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, input.ProjectID, true); err != nil {
			return err
		}
		if err := lockQuoteRequest(tx, actor, requestID); err != nil {
			return err
		}
		var editorSlot application.SubmissionCurrent
		if input.InputSource != nil {
			var slotErr error
			editorSlot, slotErr = s.lockEditorOwner(ctx, tx, actor, input.ProjectID, input.InputSource.Owner())
			if slotErr != nil {
				return slotErr
			}
		}
		project, err := lockFreeQuoteProject(tx, actor, input.ProjectID)
		if err != nil {
			return err
		}
		stored, found, err := readQuoteRequest(tx, actor, requestID, fingerprint)
		if err != nil {
			return err
		}
		if found {
			if err := json.Unmarshal(stored, &result); err != nil {
				return fmt.Errorf("decode stored free quote: %w", err)
			}
			if result.OperationID == uuid.Nil || result.ExpiresAt.IsZero() || result.QuoteMicros < 0 {
				return fmt.Errorf("decode stored free quote: invalid result shape")
			}
			return nil
		}
		var editorInput *promptapp.InputSnapshot
		var editorMapping []promptdomain.ReferenceMapping
		originalSource := input.InputSource
		if originalSource != nil {
			if editorSlot.Submission != nil {
				return application.ErrSubmissionUnresolved
			}
			if input.ExpectedSubmissionEpoch == nil || editorSlot.Epoch != *input.ExpectedSubmissionEpoch {
				return application.ErrSubmissionEpoch
			}
			snapshot, readErr := s.editorInputs(tx).ReadQuoteInput(ctx, actor, input.ProjectID, *originalSource)
			if readErr != nil {
				return readErr
			}
			editorInput = &snapshot
			prepared, mapping, prepareErr := s.compileEditorInput(ctx, tx, input, snapshot.Draft)
			if prepareErr != nil {
				return prepareErr
			}
			if originalSource.Kind == "canvas_input" {
				prepared.Source = &domain.CanvasSource{CanvasID: originalSource.CanvasID, NodeID: originalSource.NodeID, Revision: originalSource.CanvasRevision}
			}
			input = prepared
			editorMapping = mapping
		}
		now := time.Now().UTC()
		item, modelKey, err := s.prepareFreeQuoteItem(ctx, tx, actor, input, project, now)
		if err != nil {
			return err
		}
		if editorInput != nil && (item.Operation.ModelProfileVersionID == nil || item.Operation.ModelProfileVersionID.String() != *editorInput.Draft.ModelVersion) {
			return application.ErrFreeQuoteModelMissing
		}
		budget, err := s.billingStore(tx).FindBudget(ctx, actor, input.ProjectID)
		if err != nil {
			return err
		}
		available, err := budget.AvailableMicros()
		if err != nil {
			return err
		}
		ready, err := s.commercialPriceReady(ctx, tx, item.Operation.PriceRuleVersionID)
		if err != nil {
			return err
		}
		walletBlock, err := walletQuoteBlock(s.billingStore(tx).CheckWalletQuoteInTransaction(tx, input.ProjectID, []billingapp.WalletDemand{{
			ModelKey: modelKey, Micros: *item.Operation.QuoteMicros, CommercialPriceReady: ready, ReusedResult: item.Operation.ReusedFromID != nil,
		}}, actor.ScopeID))
		if err != nil {
			return err
		}
		if err := annotateWalletQuote(&item, walletBlock); err != nil {
			return err
		}
		if err := s.withDB(tx).CreateQuoteSnapshot(ctx, actor, nil, []QuoteItem{item}); err != nil {
			return err
		}
		result = application.CreateFreeQuoteResult{
			OperationID: item.Operation.ID, QuoteMicros: *item.Operation.QuoteMicros,
			QuoteDetail:     item.Operation.QuoteDetail,
			AvailableMicros: available, ExpiresAt: *item.Operation.QuoteExpiresAt,
			ReusedFromID:      item.Operation.ReusedFromID,
			Confirmable:       available >= *item.Operation.QuoteMicros && walletBlock == "",
			PromptPreparation: item.PromptPreparation,
			ReferenceMapping:  editorMapping,
		}
		if item.PromptPreparation != nil || editorInput != nil {
			result.FinalPrompt = *item.Inputs[0].TextValue
		}
		if originalSource != nil {
			if err := recordEditorSubmission(tx, actor, input.ProjectID, *originalSource, editorSlot.Epoch, *editorInput, &result); err != nil {
				return err
			}
		}
		return insertQuoteRequest(tx, actor, requestID, fingerprint, result)
	})
	if err != nil {
		return application.CreateFreeQuoteResult{}, fmt.Errorf("create free quote transaction: %w", err)
	}
	return result, nil
}

type freeQuoteProject struct {
	AllowOverseasModels bool
	DefaultModels       string
	Name                string
	StyleType           string
}

func lockFreeQuoteProject(tx *gorm.DB, actor identityapp.Principal, projectID uuid.UUID) (freeQuoteProject, error) {
	var project freeQuoteProject
	read := tx.Table("workspace.project").
		Select("allow_overseas_models, default_models::text AS default_models, name, style_type").
		Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", projectID, actor.OrgID, "active").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&project)
	if read.Error != nil {
		return freeQuoteProject{}, fmt.Errorf("lock free quote project: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return freeQuoteProject{}, ErrNotFound
	}
	return project, nil
}

func (s *Store) prepareFreeQuoteItem(ctx context.Context, tx *gorm.DB, actor identityapp.Principal,
	input application.CreateFreeQuoteInput, project freeQuoteProject, now time.Time,
) (QuoteItem, string, error) {
	if len(input.Params) == 0 && input.InputSource == nil {
		input.Params = json.RawMessage(`{}`)
	}
	if err := input.Validate(); err != nil {
		return QuoteItem{}, "", err
	}
	modelKey, err := s.resolveEffectiveQuoteModelKey(ctx, tx, input.FreeQuoteItemInput, project)
	if err != nil {
		return QuoteItem{}, "", err
	}
	input.ModelKey = modelKey
	if _, err := s.readQuoteCanvasSource(tx, input.ProjectID, input.FreeQuoteItemInput); err != nil {
		return QuoteItem{}, "", err
	}
	if input.Source != nil {
		if err := s.checkBillingBarrier(tx, domain.Operation{ProjectID: input.ProjectID, Source: input.Source}); err != nil {
			return QuoteItem{}, "", err
		}
	}
	var compilation *promptapp.Preparation
	if input.PromptTemplate != nil {
		if s.promptCompiler == nil {
			return QuoteItem{}, "", promptapp.ErrTemplateUnavailable
		}
		compiler := s.promptCompiler(tx)
		if compiler == nil {
			return QuoteItem{}, "", promptapp.ErrTemplateUnavailable
		}
		preparedPrompt, err := compiler.Prepare(ctx, actor, *input.PromptTemplate, promptapp.RuntimeContext{
			ProjectID: input.ProjectID, Capability: input.Capability, Mode: input.Mode, UserPrompt: input.Prompt,
			ServerValues: map[string]string{"项目名称": project.Name, "项目画风": project.StyleType},
		})
		if err != nil {
			return QuoteItem{}, "", err
		}
		compilation = &preparedPrompt
	}
	catalog, err := s.readFreeQuoteCatalog(ctx, tx, input, project.AllowOverseasModels, now)
	if err != nil {
		return QuoteItem{}, "", err
	}
	media, err := s.readQuoteMedia(tx, actor, input.ProjectID, input.MediaInputs)
	if err != nil {
		return QuoteItem{}, "", err
	}
	prepared, err := application.PrepareFreeQuoteWithTemplate(input, catalog, media, now, nil, compilation)
	if err != nil {
		return QuoteItem{}, "", err
	}
	if prepared.Reusable && !input.ForceRegenerate {
		candidateID, findErr := s.withDB(tx).FindReusableCompleted(ctx, actor, input.ProjectID, prepared.Operation.InputHash)
		if findErr != nil && !errors.Is(findErr, ErrNotFound) {
			return QuoteItem{}, "", findErr
		}
		if findErr == nil {
			prepared, err = application.PrepareFreeQuoteWithTemplate(input, catalog, media, now, &candidateID, compilation)
			if err != nil {
				return QuoteItem{}, "", err
			}
		}
	}
	return QuoteItem{Operation: prepared.Operation, Inputs: prepared.Inputs, PromptPreparation: prepared.PromptPreparation}, modelKey, nil
}

// A project selection always wins; an unavailable explicit selection never
// silently routes a paid request to another model.
func (s *Store) resolveEffectiveQuoteModelKey(ctx context.Context, tx *gorm.DB, input application.FreeQuoteItemInput, project freeQuoteProject) (string, error) {
	if input.ModelKey != "" {
		return input.ModelKey, nil
	}
	var defaults map[string]json.RawMessage
	if err := json.Unmarshal([]byte(project.DefaultModels), &defaults); err != nil || defaults == nil {
		return "", application.ErrFreeQuoteModelMissing
	}
	if _, exists := defaults[input.Capability]; exists {
		return resolveFreeQuoteModelKey(input, project)
	}
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return "", err
	}
	key, err := selection.LockCapabilityDefault(ctx, input.Capability)
	if errors.Is(err, catalogapp.ErrModelSourceUnavailable) {
		return "", application.ErrFreeQuoteModelMissing
	}
	return key, err
}

func resolveFreeQuoteModelKey(input application.FreeQuoteItemInput, project freeQuoteProject) (string, error) {
	if input.ModelKey != "" {
		return input.ModelKey, nil
	}
	var defaults map[string]json.RawMessage
	if err := json.Unmarshal([]byte(project.DefaultModels), &defaults); err != nil || defaults == nil {
		return "", application.ErrFreeQuoteModelMissing
	}
	var modelKey string
	if err := json.Unmarshal(defaults[input.Capability], &modelKey); err != nil || modelKey == "" {
		return "", application.ErrFreeQuoteModelMissing
	}
	return modelKey, nil
}

func (s *Store) readFreeQuoteCatalog(ctx context.Context, tx *gorm.DB, input application.CreateFreeQuoteInput, allowOverseas bool, now time.Time) (catalogapp.QuoteModelSnapshot, error) {
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return catalogapp.QuoteModelSnapshot{}, err
	}
	model, err := selection.LockQuoteModel(ctx, input.ModelKey, input.Capability, input.Mode, allowOverseas, now)
	if errors.Is(err, catalogapp.ErrModelSourceUnavailable) {
		return catalogapp.QuoteModelSnapshot{}, application.ErrFreeQuoteModelMissing
	}
	if err != nil {
		return catalogapp.QuoteModelSnapshot{}, err
	}
	available, err := s.availableForExecution(tx, model.ModelVersionID, model.ReleaseID, input.Mode)
	if err != nil {
		return catalogapp.QuoteModelSnapshot{}, err
	}
	if !available {
		return catalogapp.QuoteModelSnapshot{}, application.ErrFreeQuoteModelMissing
	}
	return model, nil
}

func readFreeQuoteMedia(tx *gorm.DB, projectID uuid.UUID, requested []application.FreeQuoteMediaInput) ([]application.FreeQuoteMediaFact, error) {
	if len(requested) == 0 {
		return nil, nil
	}
	assetIDs := make(map[uuid.UUID]struct{}, len(requested))
	for _, input := range requested {
		if input.SubjectBindingID != nil {
			return nil, application.ErrFreeQuoteInputNotReady
		}
		assetIDs[input.MediaAssetID] = struct{}{}
	}
	ordered := make([]uuid.UUID, 0, len(assetIDs))
	for id := range assetIDs {
		ordered = append(ordered, id)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].String() < ordered[j].String() })
	facts := make(map[uuid.UUID]application.FreeQuoteMediaFact, len(ordered))
	for _, id := range ordered {
		var row struct {
			MIMEType           string
			Width, Height      *int32
			ID                 uuid.UUID
			Kind               string
			Status             string
			ModerationStatus   string
			ContainsRealPerson bool
			ConsentRecordID    *uuid.UUID
			SHA256             *string
			ByteSize           int64
			DurationMS         *int64
		}
		read := tx.Table("media.media_asset").
			Select("id, kind, status, moderation_status, contains_real_person, consent_record_id, sha256, byte_size, duration_ms, mime_type, width, height").
			Where("id = ? AND project_id = ? AND NOT is_delete", id, projectID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&row)
		if read.Error != nil {
			return nil, fmt.Errorf("lock free quote media: %w", read.Error)
		}
		if read.RowsAffected != 1 || row.Status != "ready" || row.ModerationStatus != "passed" ||
			row.ContainsRealPerson || row.ConsentRecordID != nil || row.SHA256 == nil {
			return nil, application.ErrFreeQuoteInputNotReady
		}
		facts[id] = application.FreeQuoteMediaFact{
			MIMEType: row.MIMEType, Width: row.Width, Height: row.Height, ID: id, Kind: row.Kind, SHA256: *row.SHA256, ByteSize: row.ByteSize,
			DurationMS: row.DurationMS,
		}
	}
	result := make([]application.FreeQuoteMediaFact, 0, len(requested))
	for _, input := range requested {
		result = append(result, facts[input.MediaAssetID])
	}
	return result, nil
}

func (s *Store) readQuoteMedia(tx *gorm.DB, actor identityapp.Principal, project uuid.UUID, requested []application.FreeQuoteMediaInput) ([]application.FreeQuoteMediaFact, error) {
	ordinary := make([]application.FreeQuoteMediaInput, 0, len(requested))
	for _, input := range requested {
		if input.SubjectBindingID == nil {
			ordinary = append(ordinary, input)
		}
	}
	plain, err := readFreeQuoteMedia(tx, project, ordinary)
	if err != nil {
		return nil, err
	}
	result := make([]application.FreeQuoteMediaFact, 0, len(requested))
	index := 0
	for _, input := range requested {
		if input.SubjectBindingID == nil {
			result = append(result, plain[index])
			index++
			continue
		}
		owner := s.subjects(tx)
		if owner == nil {
			return nil, application.ErrFreeQuoteInputNotReady
		}
		fact, err := owner.ResolveQuote(tx.Statement.Context, actor, project, *input.SubjectBindingID)
		if err != nil {
			return nil, err
		}
		if fact.BindingID != *input.SubjectBindingID || fact.AssetID != input.MediaAssetID || fact.AssetRevision < 1 {
			return nil, application.ErrFreeQuoteInputNotReady
		}
		id := fact.BindingID
		result = append(result, application.FreeQuoteMediaFact{MIMEType: fact.MIMEType, Width: fact.Width, Height: fact.Height, ID: fact.AssetID, Kind: fact.Kind, SHA256: fact.SHA256, ByteSize: fact.ByteSize, DurationMS: fact.DurationMS, SubjectBindingID: &id, SubjectBindingSHA256: fact.BindingSHA256})
	}
	return result, nil
}

var _ application.FreeQuoteCreator = (*Store)(nil)

func walletQuoteBlock(err error) (string, error) {
	switch {
	case err == nil:
		return "", nil
	case errors.Is(err, billingdomain.ErrWalletInsufficient):
		return "credits_insufficient", nil
	case errors.Is(err, billingdomain.ErrWalletPriceUnavailable):
		return "commercial_price_unavailable", nil
	case errors.Is(err, billingdomain.ErrWalletPayerChanged):
		return "payer_changed", nil
	default:
		return "", err
	}
}

func annotateWalletQuote(item *QuoteItem, block string) error {
	if block == "" {
		return nil
	}
	var detail map[string]json.RawMessage
	if err := json.Unmarshal(item.Operation.QuoteDetail, &detail); err != nil {
		return err
	}
	detail["wallet_block"], _ = json.Marshal(block)
	encoded, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	item.Operation.QuoteDetail = encoded
	return nil
}
