package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pgateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
)

func generationReminders(ctx context.Context, tx *gorm.DB, s domain.Scope, run uuid.UUID, operations []uuid.UUID, amount int64) ([]string, error) {
	settings, err := pgagent.ReadReminderSettings(tx.WithContext(ctx), s.ActorID)
	if err != nil {
		return nil, err
	}
	rawPreferences, err := pgagent.ReadRunMediaPreferences(ctx, tx, run)
	if err != nil {
		return nil, err
	}
	preferences, err := domain.DecodeMediaPreferences(rawPreferences)
	if err != nil {
		return nil, err
	}
	inputs, err := pgateway.ReadRunQuoteInputs(ctx, tx, s.ScopeID, s.ActorID, run, operations)
	if err != nil {
		return nil, err
	}
	var referenceIDs []uuid.UUID
	modelChange := false
	for _, input := range inputs {
		switch input.Capability {
		case "video.generate":
			for _, reference := range input.References {
				referenceIDs = append(referenceIDs, reference.ID)
			}
			if preferences != nil {
				modelChange = modelChange || mediaSettingsChanged(input, preferences.Video)
			}
		case "image.generate":
			if preferences != nil {
				modelChange = modelChange || mediaSettingsChanged(input, preferences.Image)
			}
		}
	}
	var referenceVideo bool
	if settings.ReferenceVideo && len(referenceIDs) > 0 {
		referenceVideo, err = pgmedia.HasVideoReference(ctx, tx, referenceIDs)
		if err != nil {
			return nil, err
		}
	}
	credits := amount / billing.MicrosPerCredit
	if amount%billing.MicrosPerCredit > 0 {
		credits++
	}
	return settings.Reasons(credits, referenceVideo, modelChange), nil
}

func mediaSettingsChanged(input gateway.MediaInput, preference domain.MediaPreference) bool {
	if preference.ModelKey != "" && input.Model != preference.ModelKey {
		return true
	}
	resolution := preference.Params["resolution"]
	if resolution == "" {
		resolution = preference.Params["output_resolution"]
	}
	if resolution == "" {
		return false
	}
	actual, _ := input.Params["resolution"].(string)
	if actual == "" {
		actual, _ = input.Params["output_resolution"].(string)
	}
	return actual != "" && actual != resolution
}
