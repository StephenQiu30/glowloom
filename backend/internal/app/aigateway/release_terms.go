package aigateway

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// PublicationReader projects the active contract without exposing credentials,
// upstream payloads or the private purchase terms to creator catalogs.
func PublicationReader(db *gorm.DB) func(context.Context, uuid.UUID) (model.PublishedTerms, error) {
	return func(ctx context.Context, id uuid.UUID) (model.PublishedTerms, error) {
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
				media.Rates = append(media.Rates, model.PublishedMediaRate(rate))
			}
			terms.PublishedMedia = media
		case "chat":
			sale, offSale, err := m.Price.TextBandsCNY()
			if err != nil {
				return terms, err
			}
			purchase, offPurchase, err := r.Purchase.TextBandsCNY()
			if err != nil {
				return terms, err
			}
			terms.PublishedChat = &model.PublishedChat{OffPeakSale: (*model.TextRatesCNY)(offSale), OffPeakPurchase: (*model.TextRatesCNY)(offPurchase), MaxInput: m.MaxInput, MaxOutput: m.MaxOutput, RouteID: r.ID, Sale: model.TextRatesCNY(sale), Purchase: model.TextRatesCNY(purchase)}
		}
		return terms, nil
	}
}
