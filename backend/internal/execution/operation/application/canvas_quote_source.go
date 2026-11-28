package application

import (
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// QuoteSourceReader reads saved canvas inputs in the same transaction as the quote.
type QuoteSourceReader interface {
	ReadQuoteSource(project uuid.UUID, source domain.CanvasSource, exactRevision bool) (QuoteSource, error)
}

// QuoteSource carries the inputs needed to compare one saved source to a quote.
type QuoteSource struct {
	Draft *QuoteSourceDraft
	Shot  *QuoteSourceShot
}

// QuoteSourceDraft is the frozen input of a generation node or enabled batch row.
// Batch rows have positive Concurrency and resolve references after draft validation.
type QuoteSourceDraft struct {
	Capability, Mode, Prompt string
	OutputCount, Concurrency int
	Params                   json.RawMessage
	ModelProfileID           *uuid.UUID
	References               []QuoteSourceReference
	ReadBatchAssets          func() ([]uuid.UUID, error)
}

// QuoteSourceReference identifies an asset and, for generation nodes, its model role.
type QuoteSourceReference struct {
	Role         string
	MediaAssetID uuid.UUID
}

// QuoteSourceShot is the effective input of one exact saved storyboard shot.
type QuoteSourceShot struct {
	Prompt     string
	DurationMS int64
}

// ReadStoryboardQuoteShot requires a complete shot identity before reading the canvas.
func ReadStoryboardQuoteShot(reader QuoteSourceReader, project uuid.UUID, source domain.CanvasSource, exactRevision bool) (QuoteSourceShot, error) {
	if !source.Valid() || source.ShotID == nil {
		return QuoteSourceShot{}, ErrInvalidFreeQuote
	}
	facts, err := reader.ReadQuoteSource(project, source, exactRevision)
	if err != nil {
		return QuoteSourceShot{}, err
	}
	if facts.Shot == nil {
		return QuoteSourceShot{}, ErrInvalidFreeQuote
	}
	return *facts.Shot, nil
}
