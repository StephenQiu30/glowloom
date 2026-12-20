package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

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

// ReadReminderSettings can share the quote transaction when computing reminders.
func ReadReminderSettings(tx *gorm.DB, actorID uuid.UUID) (domain.ReminderSettings, error) {
	var settings domain.ReminderSettings
	q := tx.Raw(`SELECT reference_video, model_change, credit_mode, credit_threshold, revision
		FROM agent_business.reminder_settings WHERE actor_id = ?`, actorID).Scan(&settings)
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
	var query string
	var args []any
	if settings.Revision == 0 {
		query = `INSERT INTO agent_business.reminder_settings
			(reference_video, model_change, credit_mode, credit_threshold, actor_id, revision)
			VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT DO NOTHING`
		args = []any{settings.ReferenceVideo, settings.ModelChange, settings.CreditMode, settings.CreditThreshold, actorID}
	} else {
		query = `UPDATE agent_business.reminder_settings
			SET reference_video = ?, model_change = ?, credit_mode = ?, credit_threshold = ?, revision = revision + 1
			WHERE actor_id = ? AND revision = ?`
		args = []any{settings.ReferenceVideo, settings.ModelChange, settings.CreditMode, settings.CreditThreshold, actorID, settings.Revision}
	}
	q := s.db.WithContext(ctx).Exec(query, args...)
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
