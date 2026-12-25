package application

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// TextEvidence is the bounded metering envelope used for native and Pi receipts.
type TextEvidence struct {
	Usage                                     domain.Usage
	Total                                     int64
	Raw                                       []byte
	ProviderID, DispatchID, AttemptID, Finish string
	Started, Received                         time.Time
}

// MeterTextReceipt uses the originally authorized route, never current catalog prices.
func MeterTextReceipt(d Dispatch, result TextEvidence) (domain.Receipt, error) {
	model, route := d.Call.Model, d.Route
	usage := result.Usage
	if usage.Validate() != nil || usage.Input < 1 || (result.Total != 0 && result.Total != usage.Input+usage.Output) {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt := domain.Receipt{Usage: usage, UpstreamID: strings.TrimSpace(result.ProviderID)}
	if release := model.Release; release != nil {
		// Only the upstream alias and the exact reviewed snapshot are equivalent.
		// Match all nullable supplier fields against the normalized RPC. A
		// missing cached-input counter cannot be decoded as a billable zero.
		var evidence struct {
			Write  *int64 `json:"cache_write_tokens"`
			Model  string `json:"model"`
			Tier   string `json:"service_tier"`
			Input  *int64 `json:"prompt_tokens"`
			Cached *int64 `json:"cached_tokens"`
			Missed *int64 `json:"cache_miss_tokens"`
			Output *int64 `json:"completion_tokens"`
			Total  *int64 `json:"total_tokens"`
		}
		// Capability is not per-call consent. Only the original Pi step
		// with approved tools may finish with a tool invocation.
		toolResult := release.PiTools && d.Call.TextQuote.UsesTools && result.Finish == "tool-calls"
		dispatch, attempt := d.Call.ID, d.Attempt
		if dispatch == uuid.Nil || attempt == uuid.Nil || receipt.UpstreamID == "" ||
			result.DispatchID != dispatch.String() || result.AttemptID != attempt.String() ||
			(result.Finish != "stop" && result.Finish != "length" && !toolResult) ||
			json.Unmarshal(result.Raw, &evidence) != nil ||
			(release.Driver == domain.DeepSeekChatTextV1 && (evidence.Tier != "" && evidence.Tier != "default" ||
				evidence.Missed == nil || *evidence.Missed != usage.Input-usage.CacheRead)) ||
			(release.Driver != domain.DeepSeekChatTextV1 && evidence.Tier != "default" && !(release.Driver == domain.ArkDeepSeekText && evidence.Tier == "")) ||
			(evidence.Model != route.UpstreamModel && evidence.Model != release.ResponseModel) ||
			(usage.CacheWrite != 0 && evidence.Write == nil) || (evidence.Write != nil && *evidence.Write != usage.CacheWrite) || evidence.Input == nil || evidence.Cached == nil || evidence.Output == nil || evidence.Total == nil ||
			*evidence.Input != usage.Input || *evidence.Cached != usage.CacheRead || *evidence.Output != usage.Output ||
			*evidence.Total != result.Total || *evidence.Total != usage.Input+usage.Output {
			return domain.Receipt{}, domain.ErrUnknown
		}
		receipt.SupplierModel = evidence.Model
		receipt.AgentDispatchID = dispatch.String()
		receipt.AgentAttemptID = attempt.String()
	}
	var err error
	receipt.PurchaseMicros, err = priceTextReceipt(model, route, &receipt.Usage, result.Started, result.Received)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	return receipt, nil
}

func priceTextReceipt(model domain.Model, route domain.Route, u *domain.Usage, started, received time.Time) (int64, error) {
	if u.Input > model.MaxInput || u.Output > model.MaxOutput {
		return 0, domain.ErrUnknown
	}
	for _, t := range []*domain.TextTariff{route.Purchase.TextTariff, model.Price.TextTariff} {
		if t != nil && t.Schedule != "" {
			u.BillingStartedAt = started
			u.BillingReceivedAt = received.UTC()
			if _, err := model.Price.Cost(*u); err != nil {
				return 0, err
			}
			break
		}
	}
	return route.Purchase.Cost(*u)
}
