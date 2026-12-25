package aigateway

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// PublicationReader projects the active contract without exposing credentials,
// upstream payloads or the private purchase terms to creator catalogs.
func PublicationReader(ctx context.Context, db *gorm.DB, id uuid.UUID) (model.PublishedTerms, error) {
	var terms model.PublishedTerms
	m, r, err := pg.PreviewRelease(ctx, db, id)
	if errors.Is(err, domain.ErrUnavailable) {
		return terms, nil
	}
	if err != nil {
		return terms, err
	}
	switch m.Protocol {
	case "media":
		rates, err := pg.ReviewedMediaRates(ctx, db, m, r)
		if err != nil {
			return terms, err
		}
		media := &model.PublishedMedia{RouteID: r.ID, Modes: m.Modes, MaxSupplementCredits: m.Release.MaxSupplementCredits}
		if tariff := m.Price.MediaTariff; tariff != nil && tariff.Image != nil {
			media.FreeReferenceImages = tariff.Image.FreeReferenceImages
		}
		for _, rate := range rates {
			media.Rates = append(media.Rates, model.PublishedMediaRate{Metric: rate.Metric, Purchase: rate.Purchase, Sale: rate.Sale})
		}
		terms.PublishedMedia = media
		terms.AdminSummary = AdminPrice(m.Price, rates)
	case "chat":
		sale, offSale, err := m.Price.TextBandsCNY()
		if err != nil {
			return terms, err
		}
		purchase, offPurchase, err := r.Purchase.TextBandsCNY()
		if err != nil {
			return terms, err
		}
		terms.AdminSummary = AdminPrice(m.Price, nil)
		terms.PublishedChat = &model.PublishedChat{OffPeakSale: (*model.TextRatesCNY)(offSale), OffPeakPurchase: (*model.TextRatesCNY)(offPurchase), MaxInput: m.MaxInput, MaxOutput: m.MaxOutput, RouteID: r.ID, Sale: model.TextRatesCNY(sale), Purchase: model.TextRatesCNY(purchase)}
	}
	return terms, nil
}

// adminPrice uses the release snapshot, never today's exchange rate or markup.
func AdminPrice(p domain.Price, rates []pg.MediaRate) string {
	symbol := "¥"
	suffix := " × " + p.Multiplier
	if p.Currency == "USD" {
		symbol = "$"
		suffix += " · 汇率 " + p.FX
	}
	if p.Discount != "" && p.Discount != "1" {
		suffix += " · 折扣 " + p.Discount
	}
	var input, output string
	if t := p.TextTariff; t != nil && len(t.Tiers) > 0 {
		input, output = t.Tiers[0].Input, t.Tiers[0].Output
	}
	var image string
	for _, r := range rates {
		switch r.Metric {
		case "input":
			input = r.Original
		case "output":
			output = r.Original
		case "audio.generation":
			return "文生音频 " + symbol + r.Original + "/分钟" + suffix
		case "video.output.720p":
			return "720p 无参考视频 " + symbol + r.Original + "/百万 Token" + suffix
		default:
			if image == "" && strings.HasPrefix(r.Metric, "image.output.") {
				image = r.Original
			}
		}
	}
	if input != "" && output != "" {
		return "输入 " + symbol + input + " / 输出 " + symbol + output + "（每百万 Token）" + suffix
	}
	if image != "" {
		return symbol + image + "/张起" + suffix
	}
	return ""
}
