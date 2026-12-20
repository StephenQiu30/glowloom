package application

import (
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// TurnaroundTarget pins one confirmed appearance before any model invocation.
type TurnaroundTarget struct {
	EntryID          uuid.UUID  `json:"entry_id"`
	VersionID        uuid.UUID  `json:"version_id"`
	ExpectedRevision int64      `json:"expected_revision"`
	LookID           *uuid.UUID `json:"look_id,omitempty"`
}

// ReadTurnarounds accepts the original single-target contract or an ordered
// batch up to the gateway limit. Roles and versions cannot be repeated.
func ReadTurnarounds(raw json.RawMessage) ([]TurnaroundTarget, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var list []TurnaroundTarget
	if json.Unmarshal(raw, &list) == nil {
		if len(list) < 2 || len(list) > 20 || domain.ContentHash(list) != domain.Hash(raw) {
			return nil, domain.ErrInvalid
		}
	} else {
		var t TurnaroundTarget
		if json.Unmarshal(raw, &t) != nil || domain.ContentHash(t) != domain.Hash(raw) {
			return nil, domain.ErrInvalid
		}
		list = []TurnaroundTarget{t}
	}
	seen := map[uuid.UUID]bool{}
	for _, t := range list {
		if t.EntryID == uuid.Nil || t.VersionID == uuid.Nil || t.ExpectedRevision < 1 || t.ExpectedRevision > 2147483647 || t.LookID != nil && *t.LookID == uuid.Nil || seen[t.EntryID] {
			return nil, domain.ErrInvalid
		}
		seen[t.EntryID] = true
	}
	return list, nil
}

// TurnaroundsFromSelection returns the exact role order frozen at admission.
func TurnaroundsFromSelection(raw json.RawMessage) ([]TurnaroundTarget, error) {
	var sel struct {
		Sheet json.RawMessage `json:"character_turnaround"`
	}
	if len(raw) == 0 {
		return nil, nil
	}
	if json.Unmarshal(raw, &sel) != nil {
		return nil, domain.ErrInvalid
	}
	return ReadTurnarounds(sel.Sheet)
}

// TurnaroundImage contains only the image the author actually reviewed.
type TurnaroundImage struct {
	AssetID       uuid.UUID `json:"asset_id"`
	AssetRevision int64     `json:"asset_revision"`
}

// BindCharacterImage pairs an uploaded project image with a specific appearance.
type BindCharacterImage struct {
	TurnaroundImage
	VersionID        uuid.UUID  `json:"version_id"`
	ExpectedRevision int64      `json:"expected_revision"`
	LookID           *uuid.UUID `json:"look_id,omitempty"`
}

// TurnaroundResult reports order progress separately from explicit adoption.
type TurnaroundResult struct {
	CharacterTitle     string           `json:"character_title,omitempty"`
	Target             TurnaroundTarget `json:"target"`
	Status             string           `json:"status"`
	OperationID        *uuid.UUID       `json:"operation_id,omitempty"`
	OutputID           *uuid.UUID       `json:"output_id,omitempty"`
	Image              *TurnaroundImage `json:"image,omitempty"`
	ConfirmedVersionID *uuid.UUID       `json:"confirmed_version_id,omitempty"`
}
