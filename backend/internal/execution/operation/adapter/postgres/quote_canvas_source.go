package postgres

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

func decodeCanvasSource(raw []byte) (*domain.CanvasSource, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var source domain.CanvasSource
	if json.Unmarshal(raw, &source) != nil || !source.Valid() {
		return nil, fmt.Errorf("invalid stored task source")
	}
	return &source, nil
}

func (s *Store) readQuoteCanvasSource(tx *gorm.DB, projectID uuid.UUID, input application.FreeQuoteItemInput) (int, error) {
	if input.Source == nil {
		return 0, nil
	}
	if !input.Source.Valid() {
		return 0, application.ErrInvalidFreeQuote
	}
	reader := s.quoteSource(tx)
	if reader == nil {
		return 0, ErrUnavailable
	}
	facts, err := reader.ReadQuoteSource(projectID, *input.Source, true)
	if err != nil {
		return 0, err
	}
	if shot := facts.Shot; shot != nil {
		if input.Prompt != shot.Prompt || !application.StoryboardShotDurationMatches(shot.DurationMS, input.Params) {
			return 0, application.ErrInvalidFreeQuote
		}
		return 0, nil
	}
	draft := facts.Draft
	if draft == nil {
		return 0, nil
	}
	if draft.Mode != input.Mode || draft.Prompt != input.Prompt || draft.OutputCount != int(input.OutputCount) || !sameCanvasQuoteParams(draft.Params, input.Params) {
		return 0, application.ErrInvalidFreeQuote
	}
	isGeneration := input.Source.RowID == nil
	if isGeneration && (draft.Capability != input.Capability || draft.ModelProfileID == nil || len(draft.References) != len(input.MediaInputs)) {
		return 0, application.ErrInvalidFreeQuote
	}
	if draft.ModelProfileID != nil {
		var model struct{ ID uuid.UUID }
		if err := tx.Table("catalog.model_profile").
			Select("id").
			Where("model_key = ? AND NOT is_delete", input.ModelKey).
			Scan(&model).Error; err != nil {
			if isGeneration {
				return 0, fmt.Errorf("check generating model: %w", err)
			}
			return 0, fmt.Errorf("check source model: %w", err)
		}
		if model.ID != *draft.ModelProfileID {
			return 0, application.ErrInvalidFreeQuote
		}
	}
	if isGeneration {
		for index, reference := range draft.References {
			requested := input.MediaInputs[index]
			if reference.MediaAssetID != requested.MediaAssetID || reference.Role != requested.Role {
				return 0, application.ErrInvalidFreeQuote
			}
		}
		return 0, nil
	}
	if draft.ReadBatchAssets == nil {
		return 0, ErrUnavailable
	}
	assets, err := draft.ReadBatchAssets()
	if err != nil {
		return 0, err
	}
	if len(assets) != len(input.MediaInputs) {
		return 0, application.ErrInvalidFreeQuote
	}
	for i, asset := range assets {
		if asset != input.MediaInputs[i].MediaAssetID {
			return 0, application.ErrInvalidFreeQuote
		}
	}
	return draft.Concurrency, nil
}

func sameCanvasQuoteParams(saved, requested json.RawMessage) bool {
	canonical := func(raw json.RawMessage) ([]byte, error) {
		var object map[string]any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if err := decoder.Decode(&object); err != nil {
			return nil, err
		}
		if object == nil {
			return nil, application.ErrInvalidFreeQuote
		}
		return json.Marshal(object)
	}
	a, err := canonical(saved)
	if err != nil {
		return false
	}
	b, err := canonical(requested)
	return err == nil && bytes.Equal(a, b)
}

func (s *Store) readBatchQuoteSourceScope(tx *gorm.DB, input application.CreateBatchFreeQuoteInput, project freeQuoteProject) (json.RawMessage, error) {
	var first *application.FreeQuoteItemInput
	seen := map[uuid.UUID]bool{}
	for _, item := range input.Items {
		if item.Source == nil {
			continue
		}
		if first == nil {
			snapshot := item
			first = &snapshot
		}
		if item.Source.RowID == nil || item.Source.CanvasID != first.Source.CanvasID || item.Source.NodeID != first.Source.NodeID || item.Source.Revision != first.Source.Revision || seen[*item.Source.RowID] {
			return nil, application.ErrInvalidBatchFreeQuote
		}
		seen[*item.Source.RowID] = true
	}
	if first == nil {
		return json.RawMessage(`{"origin":"canvas"}`), nil
	}
	if len(seen) != len(input.Items) {
		return nil, application.ErrInvalidBatchFreeQuote
	}
	modelKey, err := resolveFreeQuoteModelKey(*first, project)
	if err != nil {
		return nil, err
	}
	first.ModelKey = modelKey
	concurrency, err := s.readQuoteCanvasSource(tx, input.ProjectID, *first)
	if err != nil {
		return nil, err
	}
	if concurrency < 1 {
		return nil, application.ErrInvalidBatchFreeQuote
	}
	return json.Marshal(struct {
		Origin      string    `json:"origin"`
		CanvasID    uuid.UUID `json:"canvas_id"`
		NodeID      uuid.UUID `json:"node_id"`
		Revision    int64     `json:"revision"`
		Concurrency int       `json:"concurrency"`
	}{"canvas", first.Source.CanvasID, first.Source.NodeID, first.Source.Revision, concurrency})
}
