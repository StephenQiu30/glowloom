package postgres

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// Unknown never frees credits or reopens a send, including client cancellation.
func (s *Store) Unknown(ctx context.Context, request, attempt uuid.UUID) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("UPDATE ai.request SET state='unknown',updated_at=clock_timestamp() WHERE id=? AND state IN ('sending','pending')", request).Error; err != nil {
			return err
		}
		return tx.Exec("UPDATE ai.attempt SET state='unknown' WHERE id=? AND request_id=? AND state IN ('sending','pending')", attempt, request).Error
	})
}

// SaveReceipt is separate from settlement: a money failure must not lose provider evidence.
func (s *Store) SaveReceipt(ctx context.Context, request, attempt uuid.UUID, receipt domain.Receipt) error {
	if receipt.Usage.Validate() != nil || receipt.PurchaseMicros < 0 {
		return domain.ErrInvalid
	}
	raw, err := json.Marshal(receipt)
	if err != nil || len(raw) > 32<<20 {
		return domain.ErrInvalid
	}
	hash := domain.Digest(raw)
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var modelData []byte
		if err := tx.Raw("SELECT contract FROM ai.request WHERE id=? FOR UPDATE", request).Row().Scan(&modelData); err != nil {
			return err
		}
		var model domain.Model
		if json.Unmarshal(modelData, &model) != nil {
			return domain.ErrInvalid
		}
		var row struct {
			Receipt  []byte
			Digest   string
			State    string
			Contract []byte
		}
		r := tx.Raw("SELECT receipt,digest,state,contract FROM ai.attempt WHERE id=? AND request_id=? FOR UPDATE", attempt, request).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if len(row.Receipt) > 0 {
			if row.Digest != hash {
				return domain.ErrConflict
			}
			return nil
		}
		if row.State != "sending" && row.State != "pending" && row.State != "unknown" {
			return domain.ErrConflict
		}
		var route domain.Route
		if json.Unmarshal(row.Contract, &route) != nil {
			return domain.ErrInvalid
		}
		if model.Release != nil {
			if err := usageEvidence(tx, request, attempt, model, receipt, hash); err != nil {
				return err
			}
		} else if err := restoreProbedQuota(tx, attempt); err != nil {
			return err
		}
		if model.UsesVideoDeliveryMeter() {
			return saveVideoReceipt(ctx, tx, request, attempt, row.State, route, model.UsesOutputVideoDuration(), receipt, raw, hash)
		}
		if receipt.PurchasePending {
			if tariff := model.Price.MediaTariff; tariff == nil || !tariff.UsesAuthorizedCeiling() && tariff.ArkAudio == nil && tariff.Image == nil ||
				receipt.Usage != (domain.Usage{}) || receipt.PurchaseMicros != 0 || receipt.DeliveryFailed {
				return domain.ErrInvalid
			}
			var result operation.GenerationResult
			if json.Unmarshal(receipt.Body, &result) != nil || result.Outcome != operation.ProviderOutcomeCompleted ||
				result.State != operation.ProviderTaskSucceeded ||
				len(result.MediaArtifacts(strings.TrimSuffix(model.Capability, ".generate"))) == 0 {
				return domain.ErrInvalid
			}
			if err := tx.Exec("UPDATE ai.attempt SET receipt=?::jsonb,digest=?,state='received',received_at=clock_timestamp() WHERE id=?", string(raw), hash, attempt).Error; err != nil {
				return err
			}
			if err := tx.Exec("UPDATE ai.request SET state='unknown',updated_at=clock_timestamp() WHERE id=?", request).Error; err != nil {
				return err
			}
			if tariff := route.Purchase.MediaTariff; tariff != nil && tariff.Meter == domain.ReportedImageAmount && receipt.UpstreamID != "" {
				return taskruntime.Enqueue(ctx, tx, ImageUsageKind, request.String(), time.Now())
			}
			return nil
		}
		cost, err := route.Purchase.Cost(receipt.Usage)
		if err != nil || cost != receipt.PurchaseMicros {
			return domain.ErrInvalid
		}
		if err := tx.Exec("UPDATE ai.attempt SET receipt=?::jsonb,digest=?,state='received',received_at=clock_timestamp() WHERE id=?", string(raw), hash, attempt).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE ai.request SET state='received',updated_at=clock_timestamp() WHERE id=? AND state IN ('sending','pending','unknown')", request).Error; err != nil {
			return err
		}
		kind := SettlementKind
		if model.RequiresDelivery() {
			kind = DeliveryKind
		}
		return taskruntime.Enqueue(ctx, tx, kind, request.String(), time.Now())
	})
}

// Settle uses the frozen sale, one hold and one settlement identity.
func (s *Store) Settle(ctx context.Context, id uuid.UUID) (domain.Record, error) {
	var record domain.Record
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			ScopeID, ActorID   uuid.UUID
			ProjectID, RunID   *uuid.UUID
			Platform, Variable bool
			InputHash          string
			Contract           []byte
		}
		r := tx.Raw(`SELECT r.scope_id,r.actor_id,r.project_id,r.run_id,r.input_hash,r.contract,
		  EXISTS(SELECT 1 FROM ai.validation_attempt WHERE request_id=r.id) AS platform,
		  COALESCE(q.contract->'MediaEstimate'->>'Variable'='true',false) AS variable
		  FROM ai.request r LEFT JOIN ai.quote q ON q.id=r.id WHERE r.id=?`, id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		extraAllowed := false
		if row.Variable && !row.Platform {
			var err error
			extraAllowed, err = allowExtraCharge(tx, row.ScopeID, row.ActorID, row.ProjectID)
			if err != nil {
				return err
			}
		}
		var account walletBalance
		if !row.Platform {
			if err := lockWallet(tx, row.ScopeID, &account); err != nil {
				return err
			}
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", id).Error; err != nil {
			return err
		}
		var err error
		record, err = scanRecord(tx, id)
		if err != nil {
			return err
		}
		if record.State == "settled" || record.State == "released" {
			return nil
		}
		if record.Receipt == nil {
			return domain.ErrUnknown
		}
		var model domain.Model
		if json.Unmarshal(row.Contract, &model) != nil {
			return domain.ErrInvalid
		}
		call := domain.Call{ID: id, Scope: row.ScopeID, Actor: row.ActorID, Hash: row.InputHash}
		if row.ProjectID != nil {
			call.Project = *row.ProjectID
		}
		if row.RunID != nil {
			call.Run = *row.RunID
		}
		if !row.Platform && record.Receipt.DeliveryFailed && model.UsesVideoDeliveryMeter() {
			return releaseHeld(tx, call, &record)
		}
		if model.UsesOutputVideoDuration() && record.Receipt.PurchasePending {
			measured, err := measureDeliveredVideo(tx, id, record.Receipt, row.Variable)
			if err != nil || !measured {
				return err
			}
		}
		if record.Receipt.PurchasePending || model.VideoMetering != nil && !record.Receipt.Usage.IsVideoUsage() {
			return nil
		}
		outputs := 1
		if model.RequiresDelivery() && !model.UsesOutputVideoDuration() {
			kind := "video"
			if model.Capability == "image.generate" {
				kind = "image"
				outputs = 0
				for _, pixels := range record.Receipt.Usage.ImagePixels {
					if pixels > 0 {
						outputs++
					}
				}
			}
			ready, err := deliveryReady(tx, id, kind, outputs, row.Variable)
			if err != nil || !ready {
				return err
			}
		}
		if row.Platform {
			if !record.Receipt.PurchaseEstimated {
				if err := closeValidation(tx, id, record.Receipt.PurchaseMicros); err != nil {
					return err
				}
			}
		} else if err := settleWallet(tx, call, model, account, &record, extraAllowed); err != nil {
			return err
		}
		if row.Variable && model.RequiresDelivery() {
			if err := publishSettledMedia(tx, id, outputs); err != nil {
				return err
			}
		}
		if err := tx.Exec("UPDATE ai.request SET state='settled',updated_at=clock_timestamp() WHERE id=?", id).Error; err != nil {
			return err
		}
		if model.Protocol == "media" && !model.RequiresDelivery() {
			var flags struct {
				ReconciliationOnly bool `json:"reconciliation_only"`
			}
			_ = json.Unmarshal(record.Receipt.Body, &flags)
			if !flags.ReconciliationOnly {
				if err := taskruntime.Enqueue(ctx, tx, "ai.deliver", id.String(), time.Now()); err != nil {
					return err
				}
			}
		}
		record.State = "settled"
		return nil
	})
	if err == nil && s.heatmapInvalidator != nil && record.State == "settled" && record.Scope != uuid.Nil {
		_ = s.heatmapInvalidator.InvalidateScope(ctx, record.Scope)
	}
	return record, err
}
