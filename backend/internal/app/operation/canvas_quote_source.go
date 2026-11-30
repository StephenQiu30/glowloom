package operation

import (
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

type quoteSourceReader struct{ tx *gorm.DB }

// ProvideQuoteSourceReader binds Canvas reads to the caller's quote transaction.
func ProvideQuoteSourceReader(tx *gorm.DB) operation.QuoteSourceReader {
	return quoteSourceReader{tx: tx}
}

func (r quoteSourceReader) ReadQuoteSource(project uuid.UUID, source operationdomain.CanvasSource, exactRevision bool) (operation.QuoteSource, error) {
	key := canvasapp.QuoteSourceKey{
		CanvasID: source.CanvasID, NodeID: source.NodeID, Revision: source.Revision,
		RowID: source.RowID, ShotID: source.ShotID, ShotRevision: source.ShotRevision,
	}
	facts, err := canvaspg.ReadQuoteSource(r.tx, project, key, exactRevision)
	if err != nil {
		return operation.QuoteSource{}, quoteSourceError(err)
	}
	var out operation.QuoteSource
	if shot := facts.Shot; shot != nil {
		out.Shot = &operation.QuoteSourceShot{
			Prompt: operation.StoryboardShotPrompt(shot.Title, shot.Action, shot.Dialogue, shot.Camera, shot.Sound), DurationMS: shot.DurationMS,
		}
	}
	if draft := facts.Generation; draft != nil {
		references := make([]operation.QuoteSourceReference, len(draft.Inputs))
		for i, ref := range draft.Inputs {
			references[i] = operation.QuoteSourceReference(ref)
		}
		out.Draft = &operation.QuoteSourceDraft{
			Capability: draft.Capability, Mode: draft.Mode, Prompt: strings.TrimSpace(draft.Prompt), OutputCount: draft.OutputCount,
			Params: draft.Params, ModelProfileID: draft.ModelProfileID, References: references,
		}
	}
	if batch := facts.Batch; batch != nil {
		out.Draft = &operation.QuoteSourceDraft{
			Mode: batch.Mode, Prompt: batch.Prompt, OutputCount: batch.OutputCount, Concurrency: batch.Concurrency,
			Params: batch.Params, ModelProfileID: batch.ModelProfileID,
			ReadBatchAssets: func() ([]uuid.UUID, error) {
				assets, err := batch.ReadAssets()
				return assets, quoteSourceError(err)
			},
		}
	}
	return out, nil
}

func quoteSourceError(err error) error {
	var revision *canvasapp.RevisionConflict
	switch {
	case errors.Is(err, canvasapp.ErrNotFound):
		return errors.Join(operation.ErrPublicNotFound, err)
	case errors.Is(err, canvasdomain.ErrInvalidCommand):
		return errors.Join(operation.ErrInvalidFreeQuote, err)
	case errors.Is(err, canvasdomain.ErrStoryboardConflict), errors.As(err, &revision):
		return errors.Join(operation.ErrQuoteSourceStale, err)
	default:
		return err
	}
}
