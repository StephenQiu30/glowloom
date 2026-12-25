package postgres

import (
	"context"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// MediaRoutePreview is read-only. The official CNY schedule is the purchase
// contract for direct Ark routes. Only the sale multiplier is configurable.
type MediaRoutePreview struct {
	Confirmation   DirectConfirmation `json:"confirmation"`
	Source         string             `json:"source"`
	Observed       string             `json:"observed"`
	Modes          []string           `json:"modes"`
	Rates          []MediaRate        `json:"rates"`
	Example        string             `json:"example"`
	PurchaseMicros int64              `json:"purchase_micros"`
	SaleMicros     int64              `json:"sale_micros"`
	Credits        int64              `json:"credits"`
	FreeReferences int64              `json:"free_references"`
}

func mediaCandidate(tx *gorm.DB, in DirectReview) (directCandidate, error) {
	var c directCandidate
	q := tx.Table("ai.direct_media_candidate AS d").
		Select("d.*,to_char(d.observed_at,'YYYY-MM-DD') observed,to_jsonb(d)::text binding,to_jsonb(d.approved_modes) AS modes").
		Where("d.model_id=? AND d.route_id=? AND d.model_enabled", in.ModelID, in.RouteID).
		Scan(&c)
	if q.Error != nil {
		return c, q.Error
	}
	if q.RowsAffected != 1 {
		return c, domain.ErrUnavailable
	}
	return c, nil
}

// PreviewMediaRoute prices a sample using the same reviewed contract as the live release.
func (s *Store) PreviewMediaRoute(ctx context.Context, in DirectReview, key []byte) (MediaRoutePreview, error) {
	var out MediaRoutePreview
	if len(key) != 32 {
		return out, domain.ErrUnavailable
	}
	if !saleFactor.MatchString(in.Multiplier) || in.Input != 0 || in.Cached != 0 || in.Output != 0 {
		return out, domain.ErrInvalid
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		c, err := mediaCandidate(tx, in)
		if err != nil {
			return err
		}
		m, _, ref, err := compileMedia(tx, c.UpstreamRevisionID, c.Mode, c.Modes, domain.Route{BaseURL: c.BaseURL, UpstreamModel: c.UpstreamID})
		if err != nil {
			return err
		}
		if ref != c.ReferenceID {
			return domain.ErrConflict
		}
		purchase := m.Price
		if c.Currency == "CNY" && in.FX == "" {
			in.FX = "1"
		}
		if c.Currency != purchase.Currency || !saleFactor.MatchString(in.FX) || c.Currency == "CNY" && in.FX != "1" {
			return domain.ErrInvalid
		}
		purchase.FX = in.FX
		sale := purchase
		sale.Multiplier = in.Multiplier
		if sale.Validate() != nil {
			return domain.ErrInvalid
		}
		out.Source, out.Observed, out.Modes = c.SourceURL, c.Observed, m.Modes
		var rows []MediaRate
		if err := tx.Table("catalog.reference_item").
			Select("metric,rate::text AS sale,rate::text AS purchase").
			Where("reference_id=?", ref).
			Order("split_part(metric,'.',2), nullif(substring(metric from '[.]([1-9][0-9]*)$'),'')::bigint NULLS LAST, metric").
			Scan(&rows).Error; err != nil {
			return err
		}
		m.Price = sale
		out.Rates, err = projectMediaRates(m, purchase, rows)
		if err != nil {
			return err
		}
		var usage domain.Usage
		switch {
		case purchase.MediaTariff != nil && purchase.MediaTariff.Meter == domain.ArkAudioDuration:
			usage = domain.Usage{AudioMode: "text2audio", AudioDurationMS: 60000}
			out.Example = "文生音频 · 1 分钟"
		case m.VideoMetering != nil:
			input := domain.MediaInput{Mode: "text2video", Params: map[string]any{"resolution": "720p", "ratio": "16:9", "duration": float64(5)}}
			terms, err := m.VideoTokenTerms(input)
			if err != nil {
				return err
			}
			tokens, err := terms.Estimate()
			if err != nil {
				return err
			}
			usage = input.VideoUsage(tokens)
			out.Example = fmt.Sprintf("720p · 16:9 · 5 秒 · 无参考视频 · %d Token", tokens)
		case purchase.MediaTariff != nil && purchase.MediaTariff.Meter == domain.ImageTokens:
			usage = domain.Usage{Input: 100, Output: 1000}
			out.Example = "文本输入 100 Token、图像输出 1000 Token"
		default:
			if purchase.MediaTariff == nil || purchase.MediaTariff.Image == nil {
				return domain.ErrUnavailable
			}
			out.FreeReferences = purchase.MediaTariff.Image.FreeReferenceImages
			usage.ImagePixels[0] = 2048 * 2048
			usage.ImageLayers = !slices.Contains(m.Modes, "text2image") && slices.Contains(m.Modes, "image_layers")
			out.Example = "2048 × 2048 · 1 张 · 无参考图"
		}
		if out.PurchaseMicros, err = purchase.Cost(usage); err != nil {
			return err
		}
		if out.SaleMicros, err = sale.Cost(usage); err != nil {
			return err
		}
		if out.Credits, err = domain.Credits(out.SaleMicros); err != nil {
			return err
		}
		expires := time.Now().Add(10 * time.Minute).Unix()
		out.Confirmation = DirectConfirmation{in, expires, s.signReview(key, in, expires, c)}
		return nil
	})
	return out, err
}
