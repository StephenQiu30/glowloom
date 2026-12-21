package aigateway_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"

	"github.com/stretchr/testify/require"
)

// The official reference is a candidate. A clean database must not include
// credentials, a sale contract or an enabled release.
func TestTextReleaseSeed(t *testing.T) {
	db := database(t)
	var row struct {
		ContextTokens, MaxOutputTokens                            int64
		InputRate, CachedRate, OutputRate, Retires, ResponseModel string
	}
	q := db.Raw(`SELECT r.response_model,p.context_tokens,p.max_output_tokens,t.input_rate::text,t.cached_rate::text,t.output_rate::text,
 (r.retire_at AT TIME ZONE 'UTC')::date::text AS retires
 FROM catalog.upstream_model m JOIN catalog.upstream_revision r ON r.upstream_model_id=m.id
 JOIN catalog.text_profile p ON p.upstream_revision_id=r.id JOIN catalog.reference_tariff t ON t.upstream_revision_id=r.id
 WHERE r.snapshot_key='2026-12-21' AND m.provider='openai' AND m.upstream_id='gpt-4o' AND t.service_tier='standard' AND t.currency='USD'`).Scan(&row)
	require.NoError(t, q.Error)
	require.EqualValues(t, 1, q.RowsAffected)
	require.EqualValues(t, 128000, row.ContextTokens)
	require.EqualValues(t, 16384, row.MaxOutputTokens)
	require.Equal(t, "2027-01-14", row.Retires)
	require.Equal(t, "gpt-4o-2024-08-06", row.ResponseModel)
	require.Equal(t, "2.50", row.InputRate)
	require.Equal(t, "1.25", row.CachedRate)
	require.Equal(t, "10.00", row.OutputRate)
}

func TestTextReleaseContract(t *testing.T) {
	m := domain.Model{ID: uuid.New(), Name: "studio", Protocol: "chat", Capability: "text.generate", Stream: true,
		MaxInput: 2048, MaxOutput: 2048, PurchaseCap: 1000000,
		Release: &domain.ModelRelease{Limits: domain.ChatDriverLimits(), Driver: domain.OpenAIChatTextV1, ID: uuid.New(), ModeSpecID: uuid.New(), SaleVersionID: uuid.New(), PurchaseVersionID: uuid.New(), ContextTokens: 2048, ResponseModel: "test-snapshot"},
		Price:   domain.Price{Currency: "USD", FX: "1", Multiplier: "1", Discount: "1", TextTariff: &domain.TextTariff{Tiers: []domain.TextTier{{TextRates: domain.TextRates{Input: "2.50", CacheRead: "1.25", CacheWrite: "0", Output: "10.00"}}}}}}
	usage := domain.Usage{Input: 1000, CacheRead: 200, Output: 500}
	cost, err := m.Price.Cost(usage)
	require.NoError(t, err)
	require.EqualValues(t, 7250, cost)
	prepare := func(extra string) (domain.Call, error) {
		return app.Prepare(m, uuid.New(), uuid.New(), uuid.Nil, uuid.New(), "k", "sdk", json.RawMessage(`{"model":"studio","messages":[{"role":"user","content":"test"}],`+extra+`}`))
	}
	ok, err := prepare(`"max_tokens":500,"temperature":0,"top_p":0.3,"stop":["end"]`)
	require.NoError(t, err)
	require.EqualValues(t, 500, ok.TextQuote.OutputLimit)
	require.Positive(t, ok.TextQuote.EstimatedMicros)
	for _, s := range []string{`"max_tokens":1500`, `"max_tokens":1,"temperature":null`, `"max_tokens":1,"seed":1`, `"max_tokens":1,"stream_options":{"include_usage":true}`, `"max_tokens":1,"stop":[]`, `"max_tokens":1,"tools":[]`} {
		_, err = prepare(s)
		require.ErrorIs(t, err, domain.ErrInvalid, s)
	}
}
