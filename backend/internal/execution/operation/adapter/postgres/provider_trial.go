package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type trialBinding struct {
	ReleaseID uuid.UUID
	Input     application.ProviderTrialQuote
}

// CreateProviderTrialQuote uses the same input validator, quote persistence,
// confirmation, budget and workflow as ordinary creation. It never sends a request.
func (s *Store) CreateProviderTrialQuote(ctx context.Context, actor identityapp.Principal, releaseID uuid.UUID, input application.ProviderTrialQuote) (application.CreateFreeQuoteResult, error) {
	if !catalogapp.IsPlatformAdmin(actor) {
		return application.CreateFreeQuoteResult{}, identityapp.ErrForbidden
	}
	if input.RequestID == uuid.Nil || releaseID == uuid.Nil || input.ProjectID == uuid.Nil || input.MaxChargeMicros < 0 || input.SupplierMaxMicros < 0 || input.SupplierMaxMicros > 1_000_000_000 || (input.SupplierCurrency != "CNY" && input.SupplierCurrency != "USD") {
		return application.CreateFreeQuoteResult{}, application.ErrInvalidFreeQuote
	}
	raw, err := json.Marshal(struct {
		ReleaseID uuid.UUID
		Input     application.ProviderTrialQuote
	}{releaseID, input})
	if err != nil {
		return application.CreateFreeQuoteResult{}, err
	}
	fingerprint := sha256.Sum256(raw)
	var result application.CreateFreeQuoteResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatform(tx, actor); err != nil {
			return err
		}
		if err := s.requireProject(tx, actor, input.ProjectID, true); err != nil {
			return err
		}
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, actor.ID.String()+"/trial.quote/"+releaseID.String()+"/"+input.RequestID.String()).Error; err != nil {
			return err
		}
		if err := lockQuoteRequest(tx, actor, input.RequestID); err != nil {
			return err
		}
		project, err := lockFreeQuoteProject(tx, actor, input.ProjectID)
		if err != nil {
			return err
		}
		stored, found, err := readQuoteRequest(tx, actor, input.RequestID, fingerprint)
		if err != nil {
			return err
		}
		if found {
			return json.Unmarshal(stored, &result)
		}
		selection, err := s.quoteCatalog(tx)
		if err != nil {
			return err
		}
		model, catalog, err := selection.LockTrialQuoteModel(ctx, releaseID, project.AllowOverseasModels)
		if errors.Is(err, catalogapp.ErrModelSourceUnavailable) {
			return application.ErrFreeQuoteModelMissing
		}
		if err != nil {
			return err
		}
		requested := application.CreateFreeQuoteInput{ProjectID: input.ProjectID, RequestID: input.RequestID.String(), FreeQuoteItemInput: application.FreeQuoteItemInput{ModelKey: model.Key, Capability: model.Capability, Mode: input.Mode, Prompt: input.Prompt, Params: input.Params, OutputCount: 1, ForceRegenerate: true}}
		if len(requested.Params) == 0 {
			requested.Params = json.RawMessage(`{}`)
		}
		for _, m := range input.MediaInputs {
			requested.MediaInputs = append(requested.MediaInputs, application.FreeQuoteMediaInput{Role: m.Role, MediaAssetID: m.MediaAssetID})
		}
		media, err := s.readQuoteMedia(tx, actor, input.ProjectID, requested.MediaInputs)
		if err != nil {
			return err
		}
		prepared, err := application.PrepareFreeQuote(requested, catalog, media, time.Now().UTC(), nil)
		if err != nil {
			return err
		}
		if input.UseQuotedCharge {
			input.MaxChargeMicros = *prepared.Operation.QuoteMicros
		} else if *prepared.Operation.QuoteMicros > input.MaxChargeMicros {
			return application.ErrInvalidFreeQuote
		}
		item := QuoteItem{Operation: prepared.Operation, Inputs: prepared.Inputs, trial: &trialBinding{ReleaseID: releaseID, Input: input}}
		walletErr := s.billingStore(tx).CheckWalletQuoteInTransaction(tx, input.ProjectID, []billingapp.WalletDemand{{
			ModelKey: model.Key, Micros: *item.Operation.QuoteMicros, CommercialPriceReady: true,
		}}, actor.ScopeID)
		if input.UseQuotedCharge && walletErr != nil {
			return walletErr
		}
		block, err := walletQuoteBlock(walletErr)
		if err != nil {
			return err
		}
		if err := annotateWalletQuote(&item, block); err != nil {
			return err
		}
		budget, err := s.billingStore(tx).FindBudget(ctx, actor, input.ProjectID)
		if err != nil {
			return err
		}
		available, err := budget.AvailableMicros()
		if err != nil {
			return err
		}
		if input.UseQuotedCharge && available < *prepared.Operation.QuoteMicros {
			return billingdomain.ErrBudgetInsufficient
		}
		if err := s.withDB(tx).CreateQuoteSnapshot(ctx, actor, nil, []QuoteItem{item}); err != nil {
			return err
		}
		result = application.CreateFreeQuoteResult{OperationID: prepared.Operation.ID, QuoteMicros: *prepared.Operation.QuoteMicros, QuoteDetail: item.Operation.QuoteDetail, AvailableMicros: available, ExpiresAt: *prepared.Operation.QuoteExpiresAt, Confirmable: available >= *prepared.Operation.QuoteMicros && block == ""}
		if err := insertQuoteRequest(tx, actor, input.RequestID, fingerprint, result); err != nil {
			return err
		}
		receipt, err := json.Marshal(map[string]string{"operation_id": result.OperationID.String(), "project_id": input.ProjectID.String()})
		if err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO catalog.config_request(actor_id,action,target_id,request_id,fingerprint,result) VALUES(?,'trial.quote',?,?,?,?::jsonb)`, actor.ID, releaseID, input.RequestID, hex.EncodeToString(fingerprint[:]), string(receipt)).Error
	})
	return result, err
}

func (s *Store) freezeTrialRelease(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, op domain.Operation, trial trialBinding) error {
	if !catalogapp.IsPlatformAdmin(actor) {
		return identityapp.ErrForbidden
	}
	admin, err := s.lockTrialAdmin(ctx, tx, actor.ID)
	if err != nil {
		return err
	}
	if !admin {
		return application.ErrFreeQuoteModelMissing
	}
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return err
	}
	ready, err := selection.LockTrialOffer(ctx, trial.ReleaseID, op.ModelProfileVersionID, op.PriceRuleVersionID, trial.Input.SupplierCurrency, trial.Input.SupplierMaxMicros)
	if err != nil {
		return err
	}
	if !ready {
		return application.ErrFreeQuoteModelMissing
	}
	if err := tx.Exec(`INSERT INTO operation.provider_binding(operation_id,release_id) VALUES(?,?)`, op.ID, trial.ReleaseID).Error; err != nil {
		return err
	}
	return tx.Exec(`INSERT INTO operation.provider_trial(operation_id,actor_id,max_charge_micros,supplier_max_micros,supplier_currency) VALUES(?,?,?,?,?)`, op.ID, actor.ID, trial.Input.MaxChargeMicros, trial.Input.SupplierMaxMicros, trial.Input.SupplierCurrency).Error
}

func (s *Store) currentTrialCatalog(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, op domain.Operation, allowOverseas bool) (bool, *uuid.UUID, *uuid.UUID, error) {
	var trial struct{ ActorID, ReleaseID uuid.UUID }
	r := tx.Raw(`SELECT trial.actor_id,binding.release_id FROM operation.provider_trial trial
		JOIN operation.provider_binding binding ON binding.operation_id=trial.operation_id
		WHERE trial.operation_id=?`, op.ID).Scan(&trial)
	if r.Error != nil {
		return false, nil, nil, r.Error
	}
	if r.RowsAffected == 0 {
		return false, nil, nil, nil
	}
	if trial.ActorID != actor.ID || !catalogapp.IsPlatformAdmin(actor) {
		return true, nil, nil, nil
	}
	admin, err := s.lockTrialAdmin(ctx, tx, actor.ID)
	if err != nil || !admin {
		return true, nil, nil, err
	}
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return true, nil, nil, err
	}
	current, err := selection.LockTrialVersions(ctx, trial.ReleaseID, allowOverseas)
	return true, current.ModelVersionID, current.PriceVersionID, err
}

// ReadProviderTrialRecovery restores the latest actor-owned release trial only
// after rechecking both platform authority and its exact project scope.
func (s *Store) ReadProviderTrialRecovery(ctx context.Context, actor identityapp.Principal, release uuid.UUID) (application.ProviderTrialRecovery, error) {
	result := application.ProviderTrialRecovery{}
	if !catalogapp.IsPlatformAdmin(actor) {
		return result, identityapp.ErrForbidden
	}
	if release == uuid.Nil {
		return result, application.ErrInvalidFreeQuote
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatform(tx, actor); err != nil {
			return err
		}
		r := tx.Raw(`SELECT op.id AS operation_id,op.project_id,receipt.request_id,op.status,trial.max_charge_micros,trial.supplier_max_micros,trial.supplier_currency
 FROM catalog.config_request receipt JOIN operation.operation op ON op.id=(receipt.result->>'operation_id')::uuid
 JOIN operation.provider_trial trial ON trial.operation_id=op.id AND trial.actor_id=receipt.actor_id
 JOIN operation.provider_binding binding ON binding.operation_id=op.id AND binding.release_id=receipt.target_id
 WHERE receipt.actor_id=? AND receipt.action='trial.quote' AND receipt.target_id=? AND NOT op.is_delete
 ORDER BY receipt.create_time DESC,op.id DESC LIMIT 1`, actor.ID, release).Scan(&result)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 0 {
			return nil
		}
		if err := s.requireProject(tx, actor, result.ProjectID, false); err != nil {
			return err
		}
		result.Found = true
		result.ConfirmRequestID = application.ProviderTrialConfirmKey(result.OperationID)
		return nil
	})
	if err != nil {
		return application.ProviderTrialRecovery{}, err
	}
	return result, nil
}
