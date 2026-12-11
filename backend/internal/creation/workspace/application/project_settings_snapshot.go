package application

import "github.com/google/uuid"

// ProjectSettingsSnapshot is the project settings projection for content consumers.
type ProjectSettingsSnapshot struct {
	ID            uuid.UUID  `json:"id"`
	Revision      int64      `json:"revision"`
	Name          string     `json:"name"`
	Description   string     `json:"description"`
	AspectRatio   string     `json:"aspect_ratio"`
	Resolution    string     `json:"resolution"`
	StyleType     string     `json:"style_type"`
	StyleSubtype  *string    `json:"style_subtype"`
	StylePresetID *uuid.UUID `json:"style_preset_id"`
}
