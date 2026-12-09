package agent

import (
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func generationReminders(tx *gorm.DB, s domain.Scope, run uuid.UUID, operations []uuid.UUID, amount int64) ([]string, error) {
	settings, err := pgagent.ReadReminderSettings(tx, s.ActorID)
	if err != nil {
		return nil, err
	}
	var authorization struct{ Preferences []byte }
	if err := tx.Raw(`SELECT model_selection->'media_preferences' AS preferences
		FROM agent_business.run_authorization WHERE root_run_id = ?`, run).Scan(&authorization).Error; err != nil {
		return nil, err
	}
	preferences, err := domain.DecodeMediaPreferences(authorization.Preferences)
	if err != nil {
		return nil, err
	}
	var quotes []struct{ Input []byte }
	if err := tx.Raw(`SELECT contract->'Raw' AS input FROM ai.quote
		WHERE id IN ? AND actor_id = ? AND scope_id = ? AND contract->>'Run' = ?`,
		operations, s.ActorID, s.ScopeID, run.String()).Scan(&quotes).Error; err != nil {
		return nil, err
	}
	var referenceIDs []uuid.UUID
	modelChange := false
	for _, quote := range quotes {
		var input gateway.MediaInput
		if err := json.Unmarshal(quote.Input, &input); err != nil {
			return nil, err
		}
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
		if err := tx.Raw(`SELECT EXISTS (SELECT 1 FROM media.media_asset WHERE id IN ? AND kind = 'video')`,
			referenceIDs).Scan(&referenceVideo).Error; err != nil {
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
