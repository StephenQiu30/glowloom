package media

import (
	"context"

	"golang.org/x/sync/semaphore"

	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

const defaultNormalizationConcurrency int64 = 2

// LocalNormalizer performs bounded in-process WebM-to-H264 MP4 normalization via FFmpeg.
type LocalNormalizer struct {
	slots *semaphore.Weighted
}

// Normalize borrows source, runs bounded FFmpeg transcoding, and transfers ownership of the result file.
func (n *LocalNormalizer) Normalize(ctx context.Context, source *mediaapp.Downloaded) (mediaapp.NormalizedUpload, error) {
	if err := n.slots.Acquire(ctx, 1); err != nil {
		return mediaapp.NormalizedUpload{}, err
	}
	defer n.slots.Release(1)

	return (mediaflow.FFUploadNormalizer{}).Normalize(ctx, source)
}

// ProvideUploadNormalizer configures the bounded in-process FFmpeg normalizer.
func ProvideUploadNormalizer() *LocalNormalizer {
	return &LocalNormalizer{slots: semaphore.NewWeighted(defaultNormalizationConcurrency)}
}
