package postgres

import (
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func saveQuoteSnapshot(tx *gorm.DB, call domain.Call, org uuid.UUID) error {
	if call.Model.Protocol == "media" {
		if call.MediaEstimate == nil {
			return domain.ErrConflict
		}
		authorized, err := call.AuthorizedCredits()
		if err != nil {
			return err
		}
		tokens, err := call.QuotedVideoTokens()
		if err != nil {
			return err
		}
		return tx.Table("ai.quote_snapshot").Create(map[string]any{
			"request_id":             call.ID,
			"org_id":                 org,
			"release_id":             modelReleaseID(call.Model),
			"max_credits":            authorized,
			"estimate_credits":       call.MediaEstimate.Credits,
			"estimated_video_tokens": gorm.Expr("NULLIF(?::bigint,0)", tokens),
		}).Error
	}

	q := call.TextQuote
	return tx.Table("ai.quote_snapshot").Create(map[string]any{
		"request_id":       call.ID,
		"org_id":           org,
		"release_id":       modelReleaseID(call.Model),
		"max_credits":      call.Limit,
		"input_bound":      q.InputBound,
		"output_limit":     q.OutputLimit,
		"estimated_micros": q.EstimatedMicros,
		"uses_tools":       q.UsesTools,
	}).Error
}

// usageEvidence is atomic with the original receipt. Pending media still
// retains the supplier task, but contributes no synthetic zero counters.
func usageEvidence(tx *gorm.DB, request, attempt uuid.UUID, m domain.Model, receipt domain.Receipt, digest string) error {
	// Only an independently recorded statement may replace missing technical
	// IDs. Neither a plausible token count nor an unrelated receipt suffices.
	if receipt.AgentDispatchID != request.String() || receipt.AgentAttemptID != attempt.String() {
		if m.Protocol == "media" || receipt.AgentDispatchID != "" || receipt.AgentAttemptID != "" {
			return domain.ErrUnknown
		}
		var count int64
		if err := tx.Table("ai.reconciliation").
			Where("request_id=? AND attempt_id=? AND evidence->>'not_charged'='false' AND evidence->>'reference'=? AND evidence->'usage'=?::jsonb",
				request, attempt, receipt.UpstreamID, platformdb.MarshalJSONB(receipt.Usage, "{}")).
			Limit(1).
			Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			return domain.ErrUnknown
		}
	}
	if m.Protocol == "media" {
		var result operation.GenerationResult
		if receipt.UpstreamID == "" ||
			json.Unmarshal(receipt.Body, &result) != nil || receipt.Pending || receipt.PurchaseEstimated ||
			(m.VideoMetering != nil && result.TaskID != receipt.UpstreamID) ||
			(m.VideoMetering == nil && (result.ProviderLogID != receipt.UpstreamID || receipt.DeliveryFailed)) {
			return domain.ErrUnknown
		}
		var raw platformdb.JSONB
		if err := tx.Table("ai.quote").Select("contract->'Raw'").Where("id=?", request).Row().Scan(&raw); err != nil {
			return err
		}
		var input domain.MediaInput
		if json.Unmarshal(raw, &input) != nil {
			return domain.ErrUnknown
		}
		var measured domain.Usage
		var meterErr error
		if m.Release.Driver == domain.ImageTokens {
			measured, meterErr = domain.ImageUsage(domain.ImageTokens, result.Usage)
		} else {
			measured, meterErr = application.MeterArkMedia(m, input, result)
		}
		if receipt.PurchasePending {
			if meterErr == nil || receipt.Usage != (domain.Usage{}) || receipt.PurchaseMicros != 0 {
				return domain.ErrUnknown
			}
			return nil
		}
		if meterErr != nil || receipt.PurchaseMicros <= 0 || measured != receipt.Usage {
			return domain.ErrUnknown
		}
		units, err := m.MediaUnits(input, receipt.Usage)
		if err != nil {
			return err
		}
		return writeUsageFacts(tx, attempt, m, receipt.UpstreamID, digest, units, receipt.DeliveryFailed)
	}
	var quote domain.TextQuote
	q := tx.Table("ai.quote_snapshot").
		Select("input_bound,output_limit,estimated_micros").
		Where("request_id=?", request).
		Scan(&quote)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || receipt.PurchaseEstimated || receipt.PurchasePending || receipt.Pending || receipt.UpstreamID == "" ||
		receipt.PurchaseMicros <= 0 || m.CheckTextUsage(receipt.Usage, quote) != nil {
		return domain.ErrUnknown
	}
	units, err := m.Price.TextMetrics(receipt.Usage)
	if err != nil {
		return err
	}
	return writeUsageFacts(tx, attempt, m, receipt.UpstreamID, digest, units, false)
}

// Keep fractional unit prices until the request total is rounded. A billed
// supplier failure has a purchase line only and never a customer charge.
// Uses a data-modifying CTE (WITH ... INSERT RETURNING ... INSERT) to insert usage_fact and charge_line atomically; GORM cannot express data-modifying CTEs.
func writeUsageFacts(tx *gorm.DB, attempt uuid.UUID, m domain.Model, reference, digest string, units map[string]int64, purchaseOnly bool) error {
	if m.Release == nil || reference == "" || len(units) == 0 {
		return domain.ErrUnknown
	}
	sides := []uuid.UUID{m.Release.PurchaseVersionID}
	if !purchaseOnly {
		sides = append(sides, m.Release.SaleVersionID)
	}
	rows := tx.Exec(`WITH facts AS (
   INSERT INTO ai.usage_fact(attempt_id,metric,quantity,receipt_id,evidence_hash)
   SELECT ?,key,value::bigint,?,? FROM jsonb_each_text(?::jsonb)
   RETURNING attempt_id,metric,quantity)
 INSERT INTO ai.charge_line(attempt_id,metric,side,tariff_version_id,raw_amount)
 SELECT f.attempt_id,f.metric,v.side,v.id,f.quantity*i.rate*CASE i.unit_quantity WHEN 1 THEN 1 ELSE 0.000001 END
 FROM facts f JOIN ai.tariff_item i ON i.metric=f.metric JOIN ai.tariff_version v ON v.id=i.tariff_version_id
 WHERE v.id IN ?`, attempt, reference, digest, platformdb.MarshalJSONB(units, "{}"), sides)
	if rows.Error != nil {
		return rows.Error
	}
	if rows.RowsAffected != int64(len(sides)*len(units)) {
		return domain.ErrUnknown
	}
	return nil
}

// A grant authorizes bounded native SDK calls without a separate estimate.
// Once a quote exists for this key, its identity, expiry and price are binding.
func checkReleaseConfirmation(tx *gorm.DB, call domain.Call) error {
	var matches bool
	q := tx.Table("ai.quote").
		Select(`id=? AND actor_id=? AND input_hash=? AND expires_at>clock_timestamp()
 AND contract->'Model'=?::jsonb AND contract->>'Origin'=? AND contract->>'Project'=? AND contract->>'Run'=?`,
			call.ID, call.Actor, call.Hash, platformdb.MarshalJSONB(call.Model, "{}"), call.Origin, call.Project.String(), call.Run.String()).
		Where("scope_id=? AND idempotency_key=?", call.Scope, call.Key).
		Scan(&matches)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected == 0 && (call.Origin != "sdk" || call.Model.Protocol == "media") || q.RowsAffected != 0 && !matches {
		return domain.ErrConflict
	}
	return nil
}
