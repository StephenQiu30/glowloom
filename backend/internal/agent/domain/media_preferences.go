package domain

import (
	"bytes"
	"encoding/json"
	"strings"

	"github.com/google/uuid"
)

// MediaPreferences carries independent creator selections for each output kind.
// Omitted fields allow the planner to choose from the project catalog.
type MediaPreferences struct {
	Image MediaPreference `json:"image,omitzero"`
	Video MediaPreference `json:"video,omitzero"`
}

// MediaPreference optionally pins a published model and its enumerated settings.
type MediaPreference struct {
	ModelKey  string            `json:"model_key,omitempty"`
	ReleaseID uuid.UUID         `json:"release_id,omitzero"`
	Params    map[string]string `json:"params,omitempty"`
}

// IsZero lets JSON omit a media kind when all of its settings are automatic.
func (p MediaPreference) IsZero() bool {
	return p.ModelKey == "" && p.ReleaseID == uuid.Nil && len(p.Params) == 0
}

// Synonyms must never give a provider two competing values for the same setting.
var mediaParameterAliases = [][2]string{{"aspect_ratio", "ratio"}, {"resolution", "output_resolution"}, {"size", "image_size"}}

// DecodeMediaPreferences validates the public manifest independently of model output.
func DecodeMediaPreferences(raw json.RawMessage) (*MediaPreferences, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var p *MediaPreferences
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if !json.Valid(raw) || decoder.Decode(&p) != nil || p == nil {
		return nil, ErrInvalid
	}
	for _, v := range []MediaPreference{p.Image, p.Video} {
		if (v.ModelKey == "") != (v.ReleaseID == uuid.Nil) || len(v.ModelKey) > 200 || strings.TrimSpace(v.ModelKey) != v.ModelKey {
			return nil, ErrInvalid
		}
		for _, pair := range mediaParameterAliases {
			if v.Params[pair[0]] != "" && v.Params[pair[1]] != "" {
				return nil, ErrInvalid
			}
		}
		for key, value := range v.Params {
			switch key {
			case "aspect_ratio", "ratio", "resolution", "output_resolution", "quality", "size", "image_size":
			default:
				return nil, ErrInvalid
			}
			if value == "" || len(value) > 200 || strings.TrimSpace(value) != value {
				return nil, ErrInvalid
			}
		}
	}
	return p, nil
}

// ApplyParams overlays the creator's choices while preserving other planned parameters.
func (p MediaPreference) ApplyParams(raw json.RawMessage) (json.RawMessage, error) {
	if len(p.Params) == 0 {
		return raw, nil
	}
	params := map[string]json.RawMessage{}
	if len(raw) > 0 && (json.Unmarshal(raw, &params) != nil || params == nil) {
		return nil, ErrInvalid
	}
	for _, pair := range mediaParameterAliases {
		if p.Params[pair[0]] != "" || p.Params[pair[1]] != "" {
			delete(params, pair[0])
			delete(params, pair[1])
		}
	}
	for key, value := range p.Params {
		params[key], _ = json.Marshal(value)
	}
	return json.Marshal(params)
}
