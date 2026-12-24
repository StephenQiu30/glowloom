package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// SettlementKind owns evidence-only funds completion.
const SettlementKind = "ai.settle"

// DeliveryKind owns archive work for an original receipt.
const DeliveryKind = "ai.deliver"

type videoUsageEvidence struct {
	Reconciliation
	PurchaseMicros  *int64 `json:"purchase_micros,omitempty"`
	ReportedInvoice bool   `json:"reported_invoice,omitempty"`
}

func saveVideoReceipt(ctx context.Context, tx *gorm.DB, request, attempt uuid.UUID, attemptState string, route domain.Route, measureDuration bool, receipt domain.Receipt, raw []byte, digest string) error {
	var result operation.GenerationResult
	if receipt.Pending || receipt.UpstreamID == "" || json.Unmarshal(receipt.Body, &result) != nil ||
		result.TaskID != receipt.UpstreamID || len(result.Images)+len(result.Audio) != 0 {
		return domain.ErrInvalid
	}
	if receipt.DeliveryFailed {
		if len(result.URLs) != 0 || result.State != operation.ProviderTaskFailed &&
			result.State != operation.ProviderTaskCancelled && result.State != operation.ProviderTaskExpired {
			return domain.ErrInvalid
		}
	} else if result.State != operation.ProviderTaskSucceeded || result.Outcome != operation.ProviderOutcomeCompleted || len(result.URLs) != 1 {
		return domain.ErrInvalid
	}
	if receipt.DeliveryFailed || attemptState == "pending" || attemptState == "unknown" {
		var original string
		q := tx.Table("ai.pending").
			Select("task_id").
			Where("request_id = ? AND attempt_id = ?", request, attempt).
			Scan(&original)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 && receipt.DeliveryFailed || q.RowsAffected > 0 && original != receipt.UpstreamID {
			return domain.ErrConflict
		}
	}
	state := "received"
	if receipt.PurchasePending {
		if receipt.Usage != (domain.Usage{}) || receipt.PurchaseMicros != 0 {
			return domain.ErrInvalid
		}
		if !receipt.DeliveryFailed && !measureDuration {
			state = "unknown"
		}
	} else {
		if measureDuration {
			return domain.ErrInvalid
		}
		cost, err := route.Purchase.Cost(receipt.Usage)
		if !receipt.Usage.IsVideoUsage() || err != nil || cost != receipt.PurchaseMicros {
			return domain.ErrInvalid
		}
	}
	if err := tx.Table("ai.attempt").
		Where("id = ?", attempt).
		Updates(map[string]any{
			"receipt":     platformdb.JSONB(raw),
			"digest":      digest,
			"state":       "received",
			"received_at": gorm.Expr("clock_timestamp()"),
		}).Error; err != nil {
		return err
	}
	q := tx.Table("ai.request").
		Where("id = ? AND state IN ?", request, []string{"sending", "pending", "unknown"}).
		Updates(map[string]any{
			"state":      state,
			"updated_at": gorm.Expr("clock_timestamp()"),
		})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ErrConflict
	}
	work := DeliveryKind
	if receipt.DeliveryFailed {
		work = SettlementKind
	}
	return taskruntime.Enqueue(ctx, tx, work, request.String(), time.Now())
}

func deliveryReady(tx *gorm.DB, request uuid.UUID, kind string, count int, variable bool) (bool, error) {
	if count <= 0 || count > 32 {
		return false, domain.ErrUnknown
	}
	var ready bool
	err := tx.Table("ai.output AS o").
		Select("count(*) = ? AND min(o.ordinal) = 1 AND max(o.ordinal) = ?", count, count).
		Joins("JOIN media.media_asset a ON a.id = o.asset_id AND a.source_ai_request_id = o.request_id AND a.sha256 = o.sha256").
		Where("o.request_id = ? AND o.kind = ? AND o.state = ? AND a.kind = o.kind", request, kind, "ready").
		Where("(a.status = ? OR (? AND a.status = ?)) AND a.moderation_status = ? AND NOT a.is_delete", "ready", variable, "processing", "passed").
		Row().Scan(&ready)
	return ready, err
}

func publishSettledMedia(tx *gorm.DB, request uuid.UUID, count int) error {
	q := tx.Table("media.media_asset").
		Where("source_ai_request_id = ? AND status = ? AND moderation_status = ? AND NOT is_delete", request, "processing", "passed").
		Where("EXISTS (SELECT 1 FROM ai.output o WHERE o.request_id = ? AND o.asset_id = media.media_asset.id AND o.sha256 = media.media_asset.sha256 AND o.state = ?)", request, "ready").
		Updates(map[string]any{
			"status":      "ready",
			"update_time": gorm.Expr("clock_timestamp()"),
		})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != int64(count) {
		return domain.ErrConflict
	}
	return nil
}

func (s *Store) reconcileSavedUsage(ctx context.Context, tx *gorm.DB, model domain.Model, in Reconciliation, digest, state string) (domain.Record, error) {
	if state != "unknown" && state != "released" || in.Usage == nil || in.Usage.Validate() != nil || model.VideoMetering != nil && !in.Usage.IsVideoUsage() {
		return domain.Record{}, domain.ErrInvalid
	}
	var attempt struct{ Contract, Receipt platformdb.JSONB }
	q := tx.Table("ai.attempt").
		Select("contract, receipt").
		Where("id = ? AND request_id = ? AND state = ?", in.Attempt, in.Request, "received").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&attempt)
	if q.Error != nil {
		return domain.Record{}, q.Error
	}
	var original domain.Receipt
	var route domain.Route
	if q.RowsAffected != 1 || json.Unmarshal(attempt.Receipt, &original) != nil || !original.PurchasePending || state == "released" && !original.DeliveryFailed ||
		original.UpstreamID != "" && in.Reference != original.UpstreamID || json.Unmarshal(attempt.Contract, &route) != nil {
		return domain.Record{}, domain.ErrConflict
	}
	var raw platformdb.JSONB
	if err := tx.Table("ai.quote").
		Select("contract->'Raw'").
		Where("id = ?", in.Request).
		Row().Scan(&raw); err != nil {
		return domain.Record{}, err
	}
	var frozen domain.MediaInput
	if json.Unmarshal(raw, &frozen) != nil {
		return domain.Record{}, domain.ErrConflict
	}
	usage := *in.Usage
	if model.VideoMetering != nil {
		measured := frozen.VideoUsage(usage.Output)
		if model.Release != nil && (usage.VideoResolution != "" && usage.VideoResolution != measured.VideoResolution ||
			usage.VideoReference && !measured.VideoReference) {
			return domain.Record{}, domain.ErrConflict
		}
		usage = measured
	}
	if tariff := model.Price.MediaTariff; tariff != nil {
		if tariff.ArkAudio != nil {
			usage.AudioMode = frozen.Mode
		}
		if tariff.Image != nil {
			if model.Release != nil && (usage.ReferenceImages != 0 && usage.ReferenceImages != int64(len(frozen.References)) ||
				usage.ImageLayers && frozen.Mode != "image_layers") {
				return domain.Record{}, domain.ErrConflict
			}
			usage.ImageLayers = frozen.Mode == "image_layers"
			usage.ReferenceImages = int64(len(frozen.References))
		}
	}
	in.Usage = &usage
	cost, err := route.Purchase.Cost(usage)
	if err != nil {
		return domain.Record{}, err
	}
	if model.Release != nil {
		units, err := model.MediaUnits(frozen, usage)
		if err != nil {
			return domain.Record{}, err
		}
		if err := writeUsageFacts(tx, in.Attempt, model, in.Reference, digest, units, original.DeliveryFailed); err != nil {
			return domain.Record{}, err
		}
	}
	evidence := videoUsageEvidence{Reconciliation: in, PurchaseMicros: &cost}
	if err := tx.Table("ai.reconciliation").Create(map[string]any{
		"request_id": in.Request,
		"attempt_id": in.Attempt,
		"actor_id":   s.actor.ID,
		"digest":     digest,
		"evidence":   platformdb.MarshalJSONB(evidence, "{}"),
	}).Error; err != nil {
		return domain.Record{}, err
	}
	if state == "released" {
		// A late invoice can only close the supplier side of a failed task.
		return scanRecord(tx, in.Request)
	}
	if err := tx.Table("ai.request").
		Where("id = ?", in.Request).
		Updates(map[string]any{
			"state":      "received",
			"updated_at": gorm.Expr("clock_timestamp()"),
		}).Error; err != nil {
		return domain.Record{}, err
	}
	if model.RequiresDelivery() && model.Capability == "image.generate" {
		if err := taskruntime.Enqueue(ctx, tx, DeliveryKind, in.Request.String(), time.Now()); err != nil {
			return domain.Record{}, err
		}
	}
	inner := *s
	inner.db = tx
	out, err := inner.Settle(ctx, in.Request)
	if errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget) {
		if err := taskruntime.Enqueue(ctx, tx, SettlementKind, in.Request.String(), time.Now()); err != nil {
			return domain.Record{}, err
		}
		return out, nil
	}
	return out, err
}

type outputDurationEvidence struct {
	DurationMS              int64  `json:"duration_ms"`
	EstimatedPurchaseMicros int64  `json:"estimated_purchase_micros"`
	OutputSHA256            string `json:"output_sha256"`
}

func applyOutputDuration(receipt *domain.Receipt, raw []byte) error {
	var evidence outputDurationEvidence
	if json.Unmarshal(raw, &evidence) != nil || evidence.DurationMS <= 0 ||
		evidence.EstimatedPurchaseMicros <= 0 || len(evidence.OutputSHA256) != 64 {
		return domain.ErrInvalid
	}
	receipt.Usage = domain.Usage{VideoDurationMS: evidence.DurationMS}
	receipt.PurchaseMicros = evidence.EstimatedPurchaseMicros
	receipt.PurchasePending = false
	receipt.PurchaseEstimated = true
	return nil
}

// measureDeliveredVideo links a measured video track to the original paid
// attempt and freezes the projected supplier amount before releasing the hold.
func measureDeliveredVideo(tx *gorm.DB, request uuid.UUID, receipt *domain.Receipt, variable bool) (bool, error) {
	var row struct {
		ID         uuid.UUID
		DurationMS int64
		SHA256     string
		Contract   platformdb.JSONB
	}
	q := tx.Table("ai.attempt AS a").
		Select("a.id, m.duration_ms, o.sha256, a.contract").
		Joins("JOIN ai.output o ON o.request_id = a.request_id").
		Joins("JOIN media.media_asset m ON m.id = o.asset_id AND m.source_ai_request_id = a.request_id AND m.sha256 = o.sha256").
		Where("a.request_id = ? AND a.state = ? AND a.receipt->>'upstream_id' = ?", request, "received", receipt.UpstreamID).
		Where("a.receipt->>'purchase_pending' = ? AND o.kind = ? AND o.state = ?", "true", "video", "ready").
		Where("m.kind = ? AND (m.status = ? OR (? AND m.status = ?)) AND m.moderation_status = ? AND NOT m.is_delete", "video", "ready", variable, "processing", "passed").
		Where("m.duration_ms > 0").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "a", Raw: true}, Options: "FOR SHARE OF o, m"}).
		Scan(&row)
	if q.Error != nil || q.RowsAffected == 0 {
		return false, q.Error
	}
	var route domain.Route
	if q.RowsAffected != 1 || json.Unmarshal(row.Contract, &route) != nil ||
		route.Purchase.MediaTariff == nil || route.Purchase.MediaTariff.Meter != domain.OutputVideoSeconds {
		return false, domain.ErrConflict
	}
	cost, err := route.Purchase.Cost(domain.Usage{VideoDurationMS: row.DurationMS})
	if err != nil {
		return false, err
	}
	raw := mustJSON(outputDurationEvidence{DurationMS: row.DurationMS, EstimatedPurchaseMicros: cost, OutputSHA256: row.SHA256})
	q = tx.Table("ai.attempt").
		Where("id = ? AND output_duration_evidence IS NULL", row.ID).
		Update("output_duration_evidence", platformdb.JSONB(raw))
	if q.Error != nil || q.RowsAffected != 1 {
		if q.Error != nil {
			return false, q.Error
		}
		return false, domain.ErrConflict
	}
	return true, applyOutputDuration(receipt, raw)
}

// reconcileVideoInvoice attaches real procurement evidence to a completed
// measured video without reopening or changing the customer's settlement.
func (s *Store) reconcileVideoInvoice(tx *gorm.DB, in Reconciliation, digest string) (domain.Record, error) {
	var original struct {
		Receipt, OutputDurationEvidence platformdb.JSONB
	}
	q := tx.Table("ai.attempt").
		Select("receipt, output_duration_evidence").
		Where("id = ? AND request_id = ? AND state = ?", in.Attempt, in.Request, "received").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&original)
	if q.Error != nil {
		return domain.Record{}, q.Error
	}
	var receipt domain.Receipt
	if q.RowsAffected != 1 || len(original.OutputDurationEvidence) == 0 ||
		json.Unmarshal(original.Receipt, &receipt) != nil || receipt.UpstreamID != in.Reference {
		return domain.Record{}, domain.ErrConflict
	}
	if in.Usage == nil || *in.Usage != (domain.Usage{ProviderAmount: in.Usage.ProviderAmount}) {
		return domain.Record{}, domain.ErrInvalid
	}
	cost, err := domain.CNYInvoiceMicros(string(in.Usage.ProviderAmount))
	if err != nil {
		return domain.Record{}, err
	}
	evidence := videoUsageEvidence{Reconciliation: in, PurchaseMicros: &cost, ReportedInvoice: true}
	if err := tx.Table("ai.reconciliation").Create(map[string]any{
		"request_id": in.Request,
		"attempt_id": in.Attempt,
		"actor_id":   s.actor.ID,
		"digest":     digest,
		"evidence":   platformdb.MarshalJSONB(evidence, "{}"),
	}).Error; err != nil {
		return domain.Record{}, err
	}
	platform, err := validationExists(tx, in.Request)
	if err != nil {
		return domain.Record{}, err
	}
	if platform {
		if err := closeValidation(tx, in.Request, cost); err != nil {
			return domain.Record{}, err
		}
	}
	return scanRecord(tx, in.Request)
}
