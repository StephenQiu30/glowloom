package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// ReadRunMediaSelections reads only source versions authorized at admission.
func ReadRunMediaSelections(ctx context.Context, tx *gorm.DB, run uuid.UUID) (json.RawMessage, error) {
	var raw []byte
	err := tx.WithContext(ctx).Table("agent_business.run_authorization").Select("model_selection->'media_pins'").Where("root_run_id=?", run).Row().Scan(&raw)
	return raw, err
}

// ReadRunMediaPreferences returns the immutable media preferences admitted for the Run.
func ReadRunMediaPreferences(ctx context.Context, tx *gorm.DB, runID uuid.UUID) (json.RawMessage, error) {
	var raw []byte
	err := tx.WithContext(ctx).Table("agent_business.run_authorization").Select("model_selection->'media_preferences'").
		Where("root_run_id = ?", runID).Row().Scan(&raw)
	return raw, err
}

// ReminderSettings reads the account's current generation reminder settings.
func (s *Store) ReminderSettings(ctx context.Context, actorID uuid.UUID) (domain.ReminderSettings, error) {
	return ReadReminderSettings(s.db.WithContext(ctx), actorID)
}

type reminderSettingsRow struct {
	ActorID         uuid.UUID `gorm:"column:actor_id"`
	ReferenceVideo  bool      `gorm:"column:reference_video"`
	ModelChange     bool      `gorm:"column:model_change"`
	CreditMode      string    `gorm:"column:credit_mode"`
	CreditThreshold int32     `gorm:"column:credit_threshold"`
	Revision        int64     `gorm:"column:revision"`
}

func (reminderSettingsRow) TableName() string {
	return "agent_business.reminder_settings"
}

// ReadReminderSettings can share the quote transaction when computing reminders.
func ReadReminderSettings(tx *gorm.DB, actorID uuid.UUID) (domain.ReminderSettings, error) {
	var settings domain.ReminderSettings
	q := tx.Table("agent_business.reminder_settings").
		Select("reference_video, model_change, credit_mode, credit_threshold, revision").
		Where("actor_id = ?", actorID).
		Scan(&settings)
	if q.Error != nil {
		return settings, q.Error
	}
	if q.RowsAffected == 0 {
		return domain.DefaultReminderSettings(), nil
	}
	return settings, nil
}

// SaveReminderSettings replaces the account settings at the expected revision.
func (s *Store) SaveReminderSettings(ctx context.Context, actorID uuid.UUID, settings domain.ReminderSettings) (domain.ReminderSettings, error) {
	if actorID == uuid.Nil {
		return settings, domain.ErrInvalid
	}
	if err := settings.Validate(); err != nil {
		return settings, err
	}
	db := s.db.WithContext(ctx)
	var q *gorm.DB
	if settings.Revision == 0 {
		row := reminderSettingsRow{
			ActorID:         actorID,
			ReferenceVideo:  settings.ReferenceVideo,
			ModelChange:     settings.ModelChange,
			CreditMode:      settings.CreditMode,
			CreditThreshold: settings.CreditThreshold,
			Revision:        1,
		}
		q = db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
	} else {
		q = db.Model(&reminderSettingsRow{}).
			Where("actor_id = ? AND revision = ?", actorID, settings.Revision).
			Updates(map[string]any{
				"reference_video":  settings.ReferenceVideo,
				"model_change":     settings.ModelChange,
				"credit_mode":      settings.CreditMode,
				"credit_threshold": settings.CreditThreshold,
				"revision":         gorm.Expr("revision + 1"),
			})
	}
	if q.Error != nil {
		return settings, q.Error
	}
	if q.RowsAffected != 1 {
		return settings, domain.ErrConflict
	}
	settings.Revision++
	return settings, nil
}

// ReadRunShotProduction reads the exact ordered selection admitted by the
// public handler, independent of later tool arguments or model output.
func ReadRunShotProduction(ctx context.Context, tx *gorm.DB, runID uuid.UUID) (json.RawMessage, error) {
	var raw []byte
	err := tx.WithContext(ctx).Table("agent_business.run_authorization").Select("model_selection->'shot_production'").Where("root_run_id = ?", runID).Row().Scan(&raw)
	return raw, err
}
