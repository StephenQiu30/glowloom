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

// PublishedChatReader projects only validated text terms for the admin catalog.
// SDK discovery has its own narrower sale-only response.
func PublishedChatReader(db *gorm.DB) func(context.Context, uuid.UUID) (*model.PublishedChat, error) {
	return func(ctx context.Context, id uuid.UUID) (*model.PublishedChat, error) {
		m, r, err := pg.PreviewTextRelease(ctx, db, id)
		if errors.Is(err, domain.ErrUnavailable) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		sale, err := m.Price.FlatTextCNY()
		if err != nil {
			return nil, err
		}
		purchase, err := r.Purchase.FlatTextCNY()
		if err != nil {
			return nil, err
		}
		return &model.PublishedChat{
			MaxInput: m.MaxInput, MaxOutput: m.MaxOutput, RouteID: r.ID,
			Sale: model.TextRatesCNY(sale), Purchase: model.TextRatesCNY(purchase),
		}, nil
	}
}
