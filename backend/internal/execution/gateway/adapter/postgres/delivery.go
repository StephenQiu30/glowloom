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
)

// DeliverySource is the accepted receipt and its original provider route.
type DeliverySource struct {
	Call       domain.Call
	Receipt    domain.Receipt
	ReceiptSHA string
	Route      domain.Route
	Created    time.Time
}

// ReadDeliverySource reads the latest attempt with a saved receipt.
func ReadDeliverySource(ctx context.Context, db *gorm.DB, id uuid.UUID) (DeliverySource, error) {
	var out DeliverySource
	var row struct {
		Contract, Receipt, Route []byte
		State, Digest            string
		CreatedAt                time.Time
	}
	err := db.WithContext(ctx).Table("ai.request AS r").
		Select("q.contract, r.state, r.created_at, a.receipt, a.digest, a.contract AS route").
		Joins("JOIN ai.quote q ON q.id = r.id").
		Joins("JOIN ai.attempt a ON a.request_id = r.id AND a.receipt IS NOT NULL").
		Where("r.id = ?", id).Order("a.number DESC").Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return out, domain.ErrUnavailable
	}
	if err != nil {
		return out, err
	}
	if json.Unmarshal(row.Contract, &out.Call) != nil || out.Call.ID != id || out.Call.Model.Protocol != "media" ||
		json.Unmarshal(row.Receipt, &out.Receipt) != nil || out.Receipt.Pending || json.Unmarshal(row.Route, &out.Route) != nil {
		return out, domain.ErrInvalid
	}
	if row.State != "settled" && (!out.Call.Model.RequiresDelivery() || row.State != "received" && row.State != "unknown") {
		return out, domain.ErrUnavailable
	}
	// The canonical receipt is hashed separately from the original transport digest.
	raw, err := domain.CanonicalJSON(row.Receipt)
	if err != nil || len(row.Digest) != 64 {
		return out, domain.ErrConflict
	}
	out.ReceiptSHA = domain.Digest(raw)
	if out.Receipt.PurchasePending && out.Call.Model.Release != nil && out.Call.Model.Capability == "image.generate" {
		record, err := scanRecord(db.WithContext(ctx), id)
		if err != nil {
			return out, err
		}
		if record.Receipt == nil || record.Receipt.PurchasePending {
			return out, domain.ErrUnknown
		}
		out.Receipt = *record.Receipt
	}
	out.Created = row.CreatedAt
	if err := originalCredential(db.WithContext(ctx), &out.Route, out.Call.Model.Release != nil, false); err != nil {
		return out, err
	}
	return out, nil
}

// RecoverableDeliverySource supplies the Gateway predicate for atomically reopening
// the original task. The immutable JSONB contract distinguishes metered video.
func RecoverableDeliverySource(ctx context.Context, tx *gorm.DB, id uuid.UUID) *gorm.DB {
	attempt := tx.WithContext(ctx).Table("ai.attempt AS a").Select("1").
		Where("a.request_id = r.id AND a.receipt IS NOT NULL")
	return tx.WithContext(ctx).Table("ai.request AS r").Select("1").Where("r.id = ?", id).
		Where("(r.state = ? OR ((r.contract->'video_metering' IS NOT NULL OR r.release_id IS NOT NULL) AND r.state IN ?))",
			"settled", []string{"received", "unknown"}).
		Where("r.contract->>'protocol' = ?", "media").
		Where("EXISTS (?)", attempt)
}

// VoiceIntent is the persisted admission for personal voice generation.
type VoiceIntent struct {
	RequestID, ScopeID, ActorID, CommandKey, DraftIntentID uuid.UUID
	InputHash                                              string
	Input, Owner                                           []byte
	CreatedAt                                              time.Time
}

// ReadVoiceIntent reports whether the request is bound to a personal voice job.
func ReadVoiceIntent(ctx context.Context, tx *gorm.DB, id uuid.UUID) (VoiceIntent, bool, error) {
	var row VoiceIntent
	q := tx.WithContext(ctx).Table("ai.voice_intent").Where("request_id = ?", id).Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// ReadDeliveryJobActor returns the authority snapshot attached to a queued job.
func ReadDeliveryJobActor(ctx context.Context, tx *gorm.DB, id uuid.UUID) ([]byte, error) {
	var row struct{ Actor []byte }
	err := tx.WithContext(ctx).Table("ai.job").Select("actor").Where("request_id = ?", id).Find(&row).Error
	return row.Actor, err
}

// LockDeliveryRequestState reads the current state while fencing concurrent updates.
func LockDeliveryRequestState(ctx context.Context, tx *gorm.DB, id uuid.UUID) (string, error) {
	var row struct{ State string }
	err := tx.WithContext(ctx).Table("ai.request").Select("state").Where("id = ?", id).
		Clauses(clause.Locking{Strength: "SHARE"}).Take(&row).Error
	return row.State, err
}

func deliveryOutput(ctx context.Context, tx *gorm.DB, id uuid.UUID) *gorm.DB {
	return tx.WithContext(ctx).Table("ai.output").Where("request_id = ?", id)
}

// DeliveryOutput is the state and verified summary used in the public task projection.
type DeliveryOutput struct {
	AssetID             uuid.UUID
	Ordinal             int
	State, Kind, SHA256 string
	Summary             []byte
}

// ListDeliveryOutputs returns outputs in receipt order.
func ListDeliveryOutputs(ctx context.Context, tx *gorm.DB, id uuid.UUID) ([]DeliveryOutput, error) {
	var rows []DeliveryOutput
	err := deliveryOutput(ctx, tx, id).Select("asset_id", "ordinal", "state", "kind", "sha256", "summary").
		Order("ordinal").Find(&rows).Error
	return rows, err
}

// DeliveryOutputPublished reports whether this output already reached public review or readiness.
func DeliveryOutputPublished(ctx context.Context, tx *gorm.DB, id uuid.UUID, ordinal int) (bool, error) {
	var n int64
	err := deliveryOutput(ctx, tx, id).Where("ordinal = ? AND state IN ?", ordinal, []string{"pending", "ready"}).
		Count(&n).Error
	return n == 1, err
}

// DeliveryManifest is the persisted byte identity used to retry delivery.
type DeliveryManifest struct {
	AssetID                                     uuid.UUID
	Manifest                                    []byte
	ManifestSHA256, SHA256, ReceiptSHA256, Kind string
}

// ReadPreparingDeliveryManifest loads the frozen identity before attempting recovery.
func ReadPreparingDeliveryManifest(ctx context.Context, tx *gorm.DB, id uuid.UUID, ordinal int) (DeliveryManifest, bool, error) {
	var row DeliveryManifest
	q := deliveryOutput(ctx, tx, id).
		Select("manifest", "manifest_sha256", "sha256", "receipt_sha256", "kind", "asset_id").
		Where("ordinal = ? AND state = ?", ordinal, "preparing").Find(&row)
	return row, q.RowsAffected == 1, q.Error
}

// ReadDeliveryAspect returns the aspect ratio frozen on the first output.
func ReadDeliveryAspect(ctx context.Context, tx *gorm.DB, id uuid.UUID) (string, error) {
	var row struct{ Aspect string }
	err := deliveryOutput(ctx, tx, id).Select("manifest->>'aspect_ratio' AS aspect").Where("ordinal = ?", 1).
		Find(&row).Error
	return row.Aspect, err
}

// ClaimDelivery records the manifest once and reserves the original output for one worker.
func ClaimDelivery(ctx context.Context, db *gorm.DB, id uuid.UUID, ordinal int, m DeliveryManifest) (uuid.UUID, error) {
	token := uuid.New()
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Table("ai.output").Clauses(clause.OnConflict{DoNothing: true}).Create(map[string]any{
			"request_id": id, "ordinal": ordinal, "asset_id": m.AssetID, "receipt_sha256": m.ReceiptSHA256,
			"sha256": m.SHA256, "manifest_sha256": m.ManifestSHA256, "manifest": gorm.Expr("?::jsonb", string(m.Manifest)), "kind": m.Kind,
		}).Error; err != nil {
			return err
		}
		var row struct {
			ManifestSHA256, State string
			LeaseUntil            *time.Time
		}
		err := deliveryOutput(ctx, tx, id).Where("ordinal = ?", ordinal).
			Select("manifest_sha256", "state", "lease_until").
			Clauses(clause.Locking{Strength: "UPDATE"}).Take(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.ErrConflict
		}
		if err != nil {
			return err
		}
		if row.ManifestSHA256 != m.ManifestSHA256 {
			return domain.ErrConflict
		}
		if row.State != "preparing" || (row.LeaseUntil != nil && row.LeaseUntil.After(time.Now())) {
			return domain.ErrUnavailable
		}
		return deliveryOutput(ctx, tx, id).Where("ordinal = ?", ordinal).
			Updates(map[string]any{"lease_id": token, "lease_until": gorm.Expr("clock_timestamp() + interval '11 minutes'")}).Error
	})
	return token, err
}

func deliveryClaim(ctx context.Context, tx *gorm.DB, id, token uuid.UUID) *gorm.DB {
	return deliveryOutput(ctx, tx, id).Where("lease_id = ? AND state = ?", token, "preparing")
}

// ReleaseDeliveryClaim clears the lease only if it still belongs to this worker.
func ReleaseDeliveryClaim(ctx context.Context, tx *gorm.DB, id, token uuid.UUID) error {
	return deliveryClaim(ctx, tx, id, token).Updates(map[string]any{"lease_id": nil, "lease_until": nil}).Error
}

// VerifyDeliveryClaim requires the same immutable manifest and an unexpired lease.
func VerifyDeliveryClaim(ctx context.Context, tx *gorm.DB, id, token uuid.UUID, manifestSHA string) error {
	var n int64
	if err := deliveryClaim(ctx, tx, id, token).
		Where("lease_until > clock_timestamp() AND manifest_sha256 = ?", manifestSHA).Count(&n).Error; err != nil {
		return err
	}
	if n != 1 {
		return domain.ErrConflict
	}
	return nil
}

// FinishDelivery records the verified summary within the caller's Media acceptance transaction.
func FinishDelivery(ctx context.Context, tx *gorm.DB, id, token uuid.UUID, state string, summary []byte) error {
	q := deliveryClaim(ctx, tx, id, token).Updates(map[string]any{
		"state": state, "summary": gorm.Expr("?::jsonb", string(summary)), "lease_id": nil,
		"lease_until": nil, "updated_at": gorm.Expr("clock_timestamp()"),
	})
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}
