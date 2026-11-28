package aigateway

import (
	"context"
	"encoding/json"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Estimate runs the same native preparation and exact sale arithmetic without writes.
func (c Creation) Estimate(ctx context.Context, a identity.Principal, p uuid.UUID, d promptdomain.Draft) (operation.GenerationEstimate, error) {
	var out operation.GenerationEstimate
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		if d.Validate() != nil || d.ModelVersion == nil || d.Mode == nil {
			return domain.ErrInvalid
		}
		m, err := readEditorModel(tx, *d.ModelVersion)
		if err != nil {
			return err
		}
		compiled, err := d.Compile()
		if err != nil {
			return domain.ErrInvalid
		}
		if m.Protocol == "media" {
			refs, err := editorReferences(compiled.Media)
			if err != nil {
				return err
			}
			refs, err = c.Runtime.freezeReferences(ctx, tx, a, p, m, refs)
			if err != nil {
				return err
			}
			params, err := editorParams(d.Params)
			if err != nil {
				return err
			}
			raw := canonical(domain.MediaInput{Model: m.Name, Capability: m.Capability, Mode: *d.Mode, Prompt: compiled.Prompt, Params: params, References: refs, OutputCount: 1})
			call, err := application.Prepare(m, a.ID, a.ScopeID, p, uuid.Nil, "estimate", "creation", raw)
			if err != nil {
				return err
			}
			if m.VideoMetering != nil {
				credits, err := call.VideoEstimatedCredits()
				if err != nil {
					return err
				}
				out = operation.GenerationEstimate{
					Credits:        strconv.FormatInt(credits, 10),
					MaximumCredits: strconv.FormatInt(call.Limit, 10),
					Kind:           "estimate",
					Basis:          "video_tokens",
					Quantity:       strconv.FormatInt(call.EstimatedVideoTokens, 10),
				}
				return nil
			}
			if tariff := m.Price.MediaTariff; tariff != nil {
				basis := "per_second"
				switch tariff.Meter {
				case domain.SpeechCharacters:
					basis = "per_1k_chars"
				case domain.ArkImagePixels, domain.ImageTokens, domain.ReportedImageAmount:
					basis = "per_image"
				}
				out = operation.GenerationEstimate{Credits: strconv.FormatInt(call.Limit, 10), Kind: "maximum", Basis: basis}
				return nil
			}
			out = operation.GenerationEstimate{Credits: strconv.FormatInt(call.Limit, 10), Kind: "estimate", Basis: "per_request", Quantity: "1"}
			return nil
		}
		if len(compiled.Media) > 0 || *d.Mode != "text_to_text" {
			return domain.ErrInvalid
		}
		editorValues, err := editorParams(d.Params)
		if err != nil {
			return err
		}
		params := make(map[string]json.RawMessage, len(editorValues))
		for k, v := range editorValues {
			params[k] = canonical(v)
		}
		raw, err := nativeCreationText(m, m.Name, compiled.Prompt, params)
		if err != nil {
			return err
		}
		call, err := application.Prepare(m, a.ID, a.ScopeID, p, uuid.Nil, "estimate", "creation", raw)
		if err != nil {
			return err
		}
		out = operation.GenerationEstimate{Credits: strconv.FormatInt(call.Limit, 10), Kind: "maximum", Basis: "request"}
		return nil
	})
	return out, err
}
