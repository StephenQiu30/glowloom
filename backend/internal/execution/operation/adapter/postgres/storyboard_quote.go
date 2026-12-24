package postgres

import (
	"errors"
	"fmt"

	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// storyboardSourceChanged keeps the source locked through admission. A reorder
// or an edit to another shot can change the document snapshot independently.
func (s *Store) storyboardSourceChanged(tx *gorm.DB, quoted domain.Operation) (bool, error) {
	reader := s.quoteSource(tx)
	if reader == nil {
		return false, ErrUnavailable
	}
	shot, err := application.ReadStoryboardQuoteShot(reader, quoted.ProjectID, *quoted.Source, false)
	if errors.Is(err, application.ErrPublicNotFound) || errors.Is(err, application.ErrInvalidFreeQuote) || errors.Is(err, application.ErrQuoteSourceStale) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	if !application.StoryboardShotDurationMatches(shot.DurationMS, quoted.Params) {
		return true, nil
	}
	var inputs []struct {
		Role, RefType string
		TextValue     *string
	}
	read := tx.Table("operation.operation_input").
		Select("role, ref_type, text_value").
		Where("operation_id = ? AND NOT is_delete", quoted.ID).
		Scan(&inputs)
	if read.Error != nil {
		return false, fmt.Errorf("read frozen storyboard quote inputs: %w", read.Error)
	}
	return len(inputs) != 1 || inputs[0].Role != "prompt" || inputs[0].RefType != "text" ||
		inputs[0].TextValue == nil || *inputs[0].TextValue != shot.Prompt, nil
}
