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
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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
			result := tx.Table("operation.batch").Create(map[string]any{
				"id":                 batch.ID,
				"project_id":         projectID,
				"kind":               batch.Kind,
				"scope":              platformdb.JSONB(batch.Scope),
				"status":             string(batch.Status),
				"total_count":        batch.TotalCount,
				"quote_total_micros": batch.QuoteTotalMicros,
			})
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
				result := tx.Table("operation.operation_input").Create(map[string]any{
					"id":             input.ID,
					"operation_id":   input.OperationID,
					"seq_no":         input.SeqNo,
					"role":           input.Role,
					"ref_type":       input.RefType,
					"ref_id":         input.RefID,
					"ref_version":    input.RefVersion,
					"text_value":     input.TextValue,
					"media_asset_id": input.MediaAssetID,
					"mask_asset_id":  input.MaskAssetID,
				})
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
	if err := tx.Table("operation.provider_binding").Create(map[string]any{
		"operation_id": op.ID,
		"release_id":   release.ID,
	}).Error; err != nil {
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
	if err := tx.Table("operation.route_pool_binding").Create(map[string]any{
		"operation_id": op.ID,
		"version_id":   pool,
	}).Error; err != nil {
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
	var promptEvidence *platformdb.JSONB
	if preparation != nil {
		encoded, err := json.Marshal(preparation)
		if err != nil {
			return fmt.Errorf("encode frozen prompt evidence: %w", err)
		}
		j := platformdb.JSONB(encoded)
		promptEvidence = &j
	}
	var source *platformdb.JSONB
	if op.Source != nil {
		body, err := json.Marshal(op.Source)
		if err != nil {
			return fmt.Errorf("encode canvas quote source: %w", err)
		}
		j := platformdb.JSONB(body)
		source = &j
	}
	var targetType *string
	if op.TargetType != "" {
		v := op.TargetType
		targetType = &v
	}
	result := tx.Table("operation.operation").Create(map[string]any{
		"id":                       op.ID,
		"project_id":               op.ProjectID,
		"batch_id":                 op.BatchID,
		"target_type":              targetType,
		"target_id":                op.TargetID,
		"target_key":               op.TargetKey,
		"target_version_no":        op.TargetVersionNo,
		"capability":               op.Capability,
		"mode":                     op.Mode,
		"model_profile_version_id": op.ModelProfileVersionID,
		"price_rule_version_id":    op.PriceRuleVersionID,
		"params":                   platformdb.JSONB(op.Params),
		"output_count":             op.OutputCount,
		"input_hash":               op.InputHash,
		"origin":                   op.Origin,
		"status":                   string(op.Status),
		"quote_micros":             op.QuoteMicros,
		"quote_detail":             nullableJSONB(op.QuoteDetail),
		"quote_expires_at":         op.QuoteExpiresAt,
		"reused_from_id":           op.ReusedFromID,
		"force_regenerate":         op.ForceRegenerate,
		"region":                   op.Region,
		"create_time":              op.CreateTime,
		"source_context":           source,
		"prompt_preparation":       promptEvidence,
	})
	if result.Error != nil {
		return fmt.Errorf("insert quoted operation: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("insert quoted operation: wrote %d rows", result.RowsAffected)
	}
	return nil
}

func nullableJSONB(value []byte) *platformdb.JSONB {
	if len(value) == 0 {
		return nil
	}
	j := platformdb.JSONB(value)
	return &j
}

func quotePromptDigest(content string) string {
	digest := sha256.Sum256([]byte(content))
	return hex.EncodeToString(digest[:])
}
