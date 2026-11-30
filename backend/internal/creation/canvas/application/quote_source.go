package application

import (
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// QuoteSourceKey locates one saved node and, optionally, a batch row or storyboard shot.
type QuoteSourceKey struct {
	CanvasID, NodeID uuid.UUID
	Revision         int64
	RowID, ShotID    *uuid.UUID
	ShotRevision     *int64
}

// QuoteSource describes the selected saved input. Ordinary legacy nodes carry no draft.
type QuoteSource struct {
	Generation *domain.GenerationConfig
	Batch      *QuoteBatch
	Shot       *domain.StoryboardDraft
}

// QuoteBatch is a selected batch row. ReadAssets resolves the ordered assets
// under the same document lock after the caller checks the draft and model.
type QuoteBatch struct {
	Mode, Prompt             string
	OutputCount, Concurrency int
	Params                   json.RawMessage
	ModelProfileID           *uuid.UUID
	ReadAssets               func() ([]uuid.UUID, error)
}
