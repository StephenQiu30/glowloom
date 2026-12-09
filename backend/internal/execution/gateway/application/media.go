package application

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// PreviewMedia normalizes the current selection without requiring a prompt.
// The returned call has no dispatch identity or deadline.
func PreviewMedia(model domain.Model, project uuid.UUID, raw json.RawMessage) (domain.Call, error) {
	call := domain.Call{Model: model, Project: project}
	if model.Protocol != "media" || model.Validate() != nil {
		return call, domain.ErrInvalid
	}
	return prepareMedia(call, raw, nil, true)
}

func prepareMedia(c domain.Call, raw json.RawMessage, estimateVideo func(domain.VideoTokenTerms) (int64, error), preview bool) (domain.Call, error) {
	var in domain.MediaInput
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF || in.Model != c.Model.Name || in.Capability != c.Model.Capability || !slices.Contains(c.Model.Modes, in.Mode) || (in.OutputCount < 1 || in.OutputCount > c.Model.MaxMediaOutputs()) || !preview && !c.Model.UsesOutputVideoDuration() && in.Mode != catalog.ArkAudioTranslate && in.Mode != "image_layers" && strings.TrimSpace(in.Prompt) == "" || len(in.Prompt) > 65536 || len(in.References) > c.Model.MediaReferenceLimit() {
		return c, domain.ErrInvalid
	}
	if in.Params == nil {
		in.Params = map[string]any{}
	}
	for name, p := range c.Model.Parameters {
		if len(p.ForModes) > 0 && !slices.Contains(p.ForModes, in.Mode) {
			continue
		}
		if _, ok := in.Params[name]; !ok && len(p.Default) > 0 {
			var v any
			if json.Unmarshal(p.Default, &v) != nil {
				return c, domain.ErrInvalid
			}
			in.Params[name] = v
		}
	}
	for name, v := range in.Params {
		p, ok := c.Model.Parameters[name]
		if !ok || len(p.ForModes) > 0 && !slices.Contains(p.ForModes, in.Mode) || validateScalar(p, v) != nil {
			return c, domain.ErrInvalid
		}
	}
	for _, ref := range in.References {
		if ref.ID == uuid.Nil || ref.Role == "" || len(ref.Role) > 64 || len(ref.Version) > 160 {
			return c, domain.ErrInvalid
		}
	}
	if c.Project == uuid.Nil && len(in.References) > 0 {
		return c, domain.ErrInvalid
	}
	if tariff := c.Model.Price.MediaTariff; tariff != nil && tariff.ArkAudio != nil && !preview {
		roles := make([]string, 0, len(in.References))
		for _, ref := range in.References {
			roles = append(roles, ref.Role)
		}
		targetLanguage, _ := in.Params["target_language"].(string)
		if !catalog.ValidArkAudioInput(in.Mode, in.Prompt, targetLanguage, roles) {
			return c, domain.ErrInvalid
		}
	}
	encodedRaw, _ := json.Marshal(in)
	c.Raw, _ = domain.CanonicalJSON(encodedRaw)
	hashInput := struct {
		Scope, Actor, Project, Run uuid.UUID
		Origin                     string
		Raw                        json.RawMessage
	}{c.Scope, c.Actor, c.Project, c.Run, c.Origin, c.Raw}
	encoded, _ := json.Marshal(hashInput)
	c.Hash = domain.Digest(encoded)
	var bound domain.Usage
	if m := c.Model.Price.MediaTariff; m != nil && m.Meter == domain.SpeechCharacters && (int64(utf8.RuneCountInString(in.Prompt)) > m.MaxQuantity || len(in.References) != 0) {
		return c, domain.ErrInvalid
	}
	if c.Model.VideoMetering != nil {
		if err := c.Model.ValidateVideoInput(c.Project, in, preview); err != nil {
			return c, err
		}
		terms, err := c.Model.VideoTokenTerms(in)
		if err != nil {
			return c, err
		}
		if estimateVideo == nil || terms.ReferenceRemainderMS > 0 {
			c.EstimatedVideoTokens, err = terms.Estimate()
		} else {
			c.EstimatedVideoTokens, err = estimateVideo(terms)
		}
		if err != nil {
			return c, err
		}
		if c.EstimatedVideoTokens <= 0 || c.EstimatedVideoTokens < terms.MinimumTokens || c.EstimatedVideoTokens > terms.MaximumTokens {
			return c, domain.ErrInvalid
		}
		bound.Output = c.Model.MaxOutput
	}
	if c.Model.UsesOutputVideoDuration() {
		if err := validateDrivenVideo(in); err != nil {
			return c, err
		}
	}
	if tariff := c.Model.Price.MediaTariff; tariff != nil && tariff.UsesAuthorizedCeiling() {
		if int64(len(in.References)) > tariff.MaxQuantity || (in.Mode == "text2image") != (len(in.References) == 0) {
			return c, domain.ErrInvalid
		}
		for _, ref := range in.References {
			if !slices.Contains([]string{"reference_image", "reference", "subject"}, ref.Role) {
				return c, domain.ErrInvalid
			}
		}
		limit, err := domain.Credits(c.Model.PurchaseCap)
		c.Limit = limit
		return c, err
	}
	amount, err := c.Model.Price.UpperCost(bound.Input, bound.Output)
	if tariff := c.Model.Price.MediaTariff; tariff != nil && tariff.ArkAudio != nil {
		amount, err = c.Model.Price.ArkAudioUpperCost(in.Mode)
	}
	if tariff := c.Model.Price.MediaTariff; tariff != nil && tariff.Meter == domain.ArkImagePixels {
		for _, ref := range in.References {
			if ref.Role != "reference_image" {
				return c, domain.ErrInvalid
			}
		}
		layers := in.Mode == "image_layers"
		if (!preview && (in.Mode == "text2image") != (len(in.References) == 0)) ||
			layers && (len(in.References) > 1 || in.OutputCount != 1) ||
			in.OutputCount > 1 && in.OutputCount+len(in.References) > 15 {
			return c, domain.ErrInvalid
		}
		amount, err = c.Model.Price.ImageUpperCost(int64(len(in.References)), in.ImageLayerCount(*tariff.Image), layers)
	}
	if err != nil {
		return c, err
	}
	c.Limit, err = domain.Credits(amount)
	return c, err
}
func validateScalar(p domain.Parameter, v any) error {
	switch p.Type {
	case "string":
		s, ok := v.(string)
		if !ok || len(s) > 10000 {
			return domain.ErrInvalid
		}
	case "boolean":
		if _, ok := v.(bool); !ok {
			return domain.ErrInvalid
		}
	case "integer", "number":
		n, ok := v.(float64)
		if !ok || math.IsNaN(n) || math.IsInf(n, 0) || math.Abs(n) > 1<<40 || p.Type == "integer" && math.Trunc(n) != n || p.Min != nil && n < *p.Min || p.Max != nil && n > *p.Max {
			return domain.ErrInvalid
		}
	default:
		return domain.ErrInvalid
	}
	if len(p.Enum) > 0 {
		actual, _ := json.Marshal(v)
		found := false
		for _, e := range p.Enum {
			var x any
			if json.Unmarshal(e, &x) != nil {
				return domain.ErrInvalid
			}
			b, _ := json.Marshal(x)
			if bytes.Equal(actual, b) {
				found = true
			}
		}
		if !found {
			return domain.ErrInvalid
		}
	}
	return nil
}

func validateDrivenVideo(in domain.MediaInput) error {
	if len(in.References) != 2 || in.Mode == "motion" && in.Prompt != "" {
		return domain.ErrInvalid
	}
	role := "driving_audio"
	if in.Mode == "motion" {
		role = "driving_video"
	}
	roles := map[string]bool{in.References[0].Role: true, in.References[1].Role: true}
	if !roles["character_image"] || !roles[role] {
		return domain.ErrInvalid
	}
	return nil
}
