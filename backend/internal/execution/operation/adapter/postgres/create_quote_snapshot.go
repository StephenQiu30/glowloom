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

	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ErrInvalidQuoteSnapshot means the prepared quote and frozen inputs disagree.
var ErrInvalidQuoteSnapshot = errors.New("invalid quote snapshot")

// QuoteItem is one prepared quote and its ordered, frozen inputs. The caller
// must validate current targets, model availability, price, and consent before
// persistence; this store does not confirm or reserve the quote.
type QuoteItem struct {
	trial             *trialBinding
	Operation         domain.Operation
	Inputs            []domain.OperationInput
	PromptPreparation *domain.PromptPreparation
}

// CreateQuoteSnapshot atomically persists one quoted operation or a quoted
// batch, with every input snapshot. No budget or provider side effect occurs.
func (s *Store) CreateQuoteSnapshot(ctx context.Context, actor identityapp.Principal, batch *domain.Batch, items []QuoteItem) error {
	if s == nil || s.db == nil {
		return ErrUnavailable
	}
	projectID, err := validateQuoteSnapshot(batch, items)
	if err != nil {
		return err
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, projectID, true); err != nil {
			return err
		}
		if batch != nil {
			result := tx.Exec(`
				INSERT INTO operation.batch
				  (id, project_id, kind, scope, status, total_count, quote_total_micros)
				VALUES (?::uuid, ?::uuid, ?, ?::jsonb, ?, ?, ?)
			`, batch.ID.String(), projectID.String(), batch.Kind, string(batch.Scope),
				string(batch.Status), batch.TotalCount, batch.QuoteTotalMicros)
			if result.Error != nil {
				return fmt.Errorf("insert quoted batch: %w", result.Error)
			}
			if result.RowsAffected != 1 {
				return fmt.Errorf("insert quoted batch: wrote %d rows", result.RowsAffected)
			}
		}
		for _, item := range items {
			if err := insertQuotedOperation(tx, item.Operation, item.PromptPreparation); err != nil {
				return err
			}
			if s.storageAdmission != nil {
				admission := s.storageAdmission(tx)
				if admission == nil {
					return ErrUnavailable
				}
				if err := admission.PinOperationStorage(ctx, item.Operation.ProjectID, item.Operation.ID); err != nil {
					return err
				}
			}
			if item.trial != nil {
				if err := s.freezeTrialRelease(ctx, tx, actor, item.Operation, *item.trial); err != nil {
					return err
				}
			} else if err := s.freezeManagedRelease(ctx, tx, item.Operation); err != nil {
				return err
			}
			for _, input := range item.Inputs {
				result := tx.Exec(`
					INSERT INTO operation.operation_input
					  (id, operation_id, seq_no, role, ref_type, ref_id,
					   ref_version, text_value, media_asset_id, mask_asset_id)
					VALUES (?::uuid, ?::uuid, ?, ?, ?, ?::uuid, ?, ?, ?::uuid, ?::uuid)
				`, input.ID.String(), input.OperationID.String(), input.SeqNo,
					input.Role, input.RefType, input.RefID, input.RefVersion,
					input.TextValue, input.MediaAssetID, input.MaskAssetID)
				if result.Error != nil {
					return fmt.Errorf("insert frozen operation input: %w", result.Error)
				}
				if result.RowsAffected != 1 {
					return fmt.Errorf("insert frozen operation input: wrote %d rows", result.RowsAffected)
				}
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("create quote snapshot transaction: %w", err)
	}
	return nil
}

func (s *Store) freezeManagedRelease(ctx context.Context, tx *gorm.DB, op domain.Operation) error {
	if op.ModelProfileVersionID == nil {
		return nil
	}
	selection, err := s.quoteCatalog(tx)
	if err != nil {
		return err
	}
	release, err := selection.LockManagedQuoteRelease(ctx, *op.ModelProfileVersionID, op.PriceRuleVersionID)
	if errors.Is(err, catalogapp.ErrModelSourceUnavailable) {
		return application.ErrWorkflowModelUnavailable
	}
	if err != nil {
		return fmt.Errorf("read quote release: %w", err)
	}
	if release == nil {
		return nil
	}
	// The binding's foreign key locks the release before the next statement
	// reads the pool, so a publication already holding that lock commits first.
	if err := tx.Exec(`INSERT INTO operation.provider_binding(operation_id,release_id) VALUES(?,?)`, op.ID, release.ID).Error; err != nil {
		return fmt.Errorf("freeze quote release: %w", err)
	}
	// An Agent authorization remains pinned to its quoted release.
	if !release.AllowsPool || op.Origin == string(domain.OriginAgent) {
		return nil
	}
	pool, err := selection.QuotePoolVersion(ctx, release.ID)
	if err != nil {
		return fmt.Errorf("read quote route pool: %w", err)
	}
	if pool == uuid.Nil {
		return nil
	}
	if err := tx.Exec(`INSERT INTO operation.route_pool_binding(operation_id,version_id) VALUES(?,?)`, op.ID, pool).Error; err != nil {
		return fmt.Errorf("freeze quote route pool: %w", err)
	}
	return nil
}

func validateQuoteSnapshot(batch *domain.Batch, items []QuoteItem) (uuid.UUID, error) {
	if len(items) == 0 || len(items) > 150 || (batch == nil && len(items) != 1) {
		return uuid.Nil, ErrInvalidQuoteSnapshot
	}
	projectID := items[0].Operation.ProjectID
	var total int64
	for _, item := range items {
		op := item.Operation
		if op.Validate() != nil || op.ProjectID != projectID ||
			op.Status != domain.StatusQuoted || op.Origin == "upload" ||
			op.ConfirmedAt != nil || op.ReservationID != nil || op.SettledMicros != nil ||
			op.QuoteMicros == nil ||
			len(item.Inputs) == 0 {
			return uuid.Nil, ErrInvalidQuoteSnapshot
		}
		if batch == nil && op.BatchID != nil ||
			batch != nil && (op.BatchID == nil || *op.BatchID != batch.ID) {
			return uuid.Nil, ErrInvalidQuoteSnapshot
		}
		if *op.QuoteMicros > math.MaxInt64-total {
			return uuid.Nil, ErrInvalidQuoteSnapshot
		}
		total += *op.QuoteMicros
		for _, input := range item.Inputs {
			if input.OperationID != op.ID || input.Validate() != nil {
				return uuid.Nil, ErrInvalidQuoteSnapshot
			}
		}
		if item.PromptPreparation != nil {
			if item.PromptPreparation.ValidateFor(op.Capability) != nil || op.Origin != "canvas" || op.TargetType != "free" || len(item.Inputs) == 0 || item.Inputs[0].SeqNo != 0 || item.Inputs[0].Role != "prompt" || item.Inputs[0].RefType != "text" || item.Inputs[0].TextValue == nil {
				return uuid.Nil, ErrInvalidQuoteSnapshot
			}
			if quotePromptDigest(*item.Inputs[0].TextValue) != item.PromptPreparation.ContentSHA256 {
				return uuid.Nil, ErrInvalidQuoteSnapshot
			}
		}
	}
	if batch != nil && (batch.Validate() != nil || batch.ProjectID != projectID ||
		batch.Status != domain.BatchStatusQuoted || batch.TotalCount != int32(len(items)) ||
		batch.SucceededCount != 0 || batch.FailedCount != 0 || batch.UnknownCount != 0 ||
		batch.QuoteTotalMicros != total) {
		return uuid.Nil, ErrInvalidQuoteSnapshot
	}
	return projectID, nil
}

func insertQuotedOperation(tx *gorm.DB, op domain.Operation, preparation *domain.PromptPreparation) error {
	var promptEvidence any
	if preparation != nil {
		encoded, err := json.Marshal(preparation)
		if err != nil {
			return fmt.Errorf("encode frozen prompt evidence: %w", err)
		}
		promptEvidence = string(encoded)
	}
	var source any
	if op.Source != nil {
		body, err := json.Marshal(op.Source)
		if err != nil {
			return fmt.Errorf("encode canvas quote source: %w", err)
		}
		source = string(body)
	}
	result := tx.Exec(`
		INSERT INTO operation.operation
		  (id, project_id, batch_id, target_type, target_id, target_key,
		   target_version_no, capability, mode, model_profile_version_id,
		   price_rule_version_id, params, output_count, input_hash, origin,
		   status, quote_micros, quote_detail, quote_expires_at, reused_from_id,
		   force_regenerate, region, create_time,source_context,prompt_preparation)
		VALUES (?::uuid, ?::uuid, ?::uuid, NULLIF(?, ''), ?::uuid, ?,
		        ?, ?, ?, ?::uuid, ?::uuid, ?::jsonb, ?, ?, ?,
		        ?, ?, ?::jsonb, ?, ?::uuid, ?, ?, ?,?::jsonb,?::jsonb)
	`, op.ID.String(), op.ProjectID.String(), op.BatchID, op.TargetType,
		op.TargetID, op.TargetKey, op.TargetVersionNo, op.Capability, op.Mode,
		op.ModelProfileVersionID, op.PriceRuleVersionID, string(op.Params),
		op.OutputCount, op.InputHash, op.Origin, string(op.Status),
		op.QuoteMicros, nullableJSON(op.QuoteDetail), op.QuoteExpiresAt,
		op.ReusedFromID, op.ForceRegenerate, op.Region, op.CreateTime, source, promptEvidence)
	if result.Error != nil {
		return fmt.Errorf("insert quoted operation: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert quoted operation: wrote %d rows", result.RowsAffected)
	}
	return nil
}

func nullableJSON(value []byte) any {
	if len(value) == 0 {
		return nil
	}
	return string(value)
}

func quotePromptDigest(content string) string {
	digest := sha256.Sum256([]byte(content))
	return hex.EncodeToString(digest[:])
}
