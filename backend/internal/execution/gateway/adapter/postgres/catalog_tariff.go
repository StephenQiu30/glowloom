package postgres

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// RegisterCatalogTariffInput registers or updates model specs and pricing for
// an existing route whose upstream model is not in the built-in presets.
type RegisterCatalogTariffInput struct {
	RouteID          uuid.UUID `json:"route_id"`
	Currency         string    `json:"currency"`
	SourceURL        string    `json:"source_url,omitempty"`
	InputRate        string    `json:"input_rate,omitempty"`
	CachedRate       string    `json:"cached_rate,omitempty"`
	OutputRate       string    `json:"output_rate,omitempty"`
	ContextTokens    int64     `json:"context_tokens,omitempty"`
	MaxOutputTokens  int64     `json:"max_output_tokens,omitempty"`
	SupportsStream   *bool     `json:"supports_stream,omitempty"`
	PerImageRate     string    `json:"per_image_rate,omitempty"`
	ImageSizes       []string  `json:"image_sizes,omitempty"`
	MaxOutputs       int       `json:"max_outputs,omitempty"`
	VideoResolutions []string  `json:"video_resolutions,omitempty"`
	MinDuration      int       `json:"min_duration,omitempty"`
	MaxDuration      int       `json:"max_duration,omitempty"`
	VideoRate        string    `json:"video_rate,omitempty"`
}

// RegisterCatalogTariffResult identifies the catalog records created.
type RegisterCatalogTariffResult struct {
	UpstreamRevisionID uuid.UUID `json:"upstream_revision_id"`
	ReferenceID        uuid.UUID `json:"reference_id"`
}

func nullableRate(raw string) (any, bool) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return nil, true
	}
	if !saleFactor.MatchString(v) {
		return nil, false
	}
	return v, true
}

func nullablePosInt(v int64) any {
	if v <= 0 {
		return nil
	}
	return v
}

func pgTextArray(items []string) any {
	cleaned := make([]string, 0, len(items))
	for _, s := range items {
		if v := strings.TrimSpace(s); v != "" {
			cleaned = append(cleaned, v)
		}
	}
	if len(cleaned) == 0 {
		return nil
	}
	return "{" + strings.Join(cleaned, ",") + "}"
}

// RegisterCatalogTariff writes model specs and pricing via the SECURITY DEFINER
// PostgreSQL boundary so the route enters the standard preview-and-apply flow.
func (s *Store) RegisterCatalogTariff(ctx context.Context, in RegisterCatalogTariffInput) (RegisterCatalogTariffResult, error) {
	var out RegisterCatalogTariffResult
	cur := strings.TrimSpace(strings.ToUpper(in.Currency))
	src := strings.TrimSpace(in.SourceURL)
	if in.RouteID == uuid.Nil || (cur != "USD" && cur != "CNY") || (src != "" && !strings.HasPrefix(src, "https://")) {
		return out, domain.ErrInvalid
	}
	inputRate, ok := nullableRate(in.InputRate)
	if !ok {
		return out, domain.ErrInvalid
	}
	cachedRate, ok := nullableRate(in.CachedRate)
	if !ok {
		return out, domain.ErrInvalid
	}
	outputRate, ok := nullableRate(in.OutputRate)
	if !ok {
		return out, domain.ErrInvalid
	}
	perImageRate, ok := nullableRate(in.PerImageRate)
	if !ok {
		return out, domain.ErrInvalid
	}
	videoRate, ok := nullableRate(in.VideoRate)
	if !ok {
		return out, domain.ErrInvalid
	}
	stream := true
	if in.SupportsStream != nil {
		stream = *in.SupportsStream
	}

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		q := tx.Raw(
			`SELECT upstream_revision_id, reference_id FROM ai.register_catalog_tariff(?,?,?,?,?,?,?,?,?,?,?,?,?::text[],?,?::text[],?,?,?)`,
			s.actor.ID, s.actor.SessionID, in.RouteID, cur, src,
			inputRate, cachedRate, outputRate,
			nullablePosInt(in.ContextTokens), nullablePosInt(in.MaxOutputTokens), stream, perImageRate,
			pgTextArray(in.ImageSizes), nullablePosInt(int64(in.MaxOutputs)),
			pgTextArray(in.VideoResolutions), nullablePosInt(int64(in.MinDuration)), nullablePosInt(int64(in.MaxDuration)), videoRate,
		).Scan(&out)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || out.ReferenceID == uuid.Nil {
			return domain.ErrInvalid
		}
		return nil
	})
	return out, err
}
