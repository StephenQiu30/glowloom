package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
)

// EpisodeImpact locks the only direct production dependency of a script head.
// Plans are immutable inputs to canvas generation. Changing that head makes
// savedEpisode require a review instead of replacing any manual output.
func EpisodeImpact(ctx context.Context, tx *gorm.DB, episode uuid.UUID) (bool, error) {
	current, err := pgagent.ReadEpisodePlan(ctx, tx, episode, true)
	return current.Revision > 0, err
}
