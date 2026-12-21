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
			count, err := editorOutputCount(d.Params, m)
			if err != nil {
				return err
			}
			raw := canonical(domain.MediaInput{Model: m.Name, Capability: m.Capability, Mode: *d.Mode, Prompt: compiled.Prompt, Params: params, References: refs, OutputCount: count})
			call, err := application.PreviewMedia(m, p, raw)
			if err != nil {
				return err
			}
			estimate, err := c.store(tx, a).PreviewMediaCredits(ctx, call)
			if err != nil {
				return err
			}
			out = operation.GenerationEstimate{Credits: strconv.FormatInt(estimate.Credits, 10), Kind: estimate.Kind, Basis: estimate.Basis, Quantity: estimate.Quantity}
			if m.Release != nil && estimate.Variable {
				call.MediaEstimate = &estimate
				authorized, err := call.AuthorizedCredits()
				if err != nil {
					return err
				}
				out.MaximumCredits = strconv.FormatInt(authorized, 10)
			}
			return nil
		}
		if len(compiled.Media) > 0 || *d.Mode != "text_to_text" {
			return domain.ErrInvalid
		}
		if _, err := editorOutputCount(d.Params, m); err != nil {
			return err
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
