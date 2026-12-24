package postgres

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type collabFieldVersionRow struct {
	DocumentID uuid.UUID `gorm:"column:document_id"`
	Epoch      uuid.UUID `gorm:"column:epoch"`
	FieldKey   string    `gorm:"column:field_key"`
	LastSeq    int64     `gorm:"column:last_seq"`
	ActorID    uuid.UUID `gorm:"column:actor_id"`
	SessionID  uuid.UUID `gorm:"column:session_id"`
	UpdateID   uuid.UUID `gorm:"column:update_id"`
}

func (collabFieldVersionRow) TableName() string { return "canvas.collab_field_version" }

// A group's version is the sequence of the last accepted change in this epoch.
// The caller holds the document lock and has verified the candidate's head.
func checkYjsFieldVersions(tx *gorm.DB, actor uuid.UUID, row yjsRow, input application.YjsUpdate, groups *application.YjsConflictGroups) (string, error) {
	if groups == nil {
		return "", fmt.Errorf("runtime did not return collaboration conflict groups")
	}
	if len(groups.Reads)+len(groups.Writes) > 40000 {
		return "UPDATE_TOO_COMPLEX", nil
	}
	// On an existing document, pre-upgrade group versions are not available.
	// Pin the floor under the same lock, including when the first attempt conflicts.
	floor := row.CommitSeq
	if row.GuardSince == nil {
		if err := tx.Table("canvas.collab_document").Where("document_id = ?", row.DocumentID).Update("guard_since", floor).Error; err != nil {
			return "", err
		}
	} else {
		floor = *row.GuardSince
	}
	if input.Guard == nil {
		return "", nil // Internal commands already carry their exact server-side CAS head.
	}
	base := int64(input.Guard.BaseSeq)
	if base < floor {
		return "WRITE_BASE_EXPIRED", nil
	}
	if base == row.CommitSeq || len(groups.Reads)+len(groups.Writes) == 0 {
		return "", nil
	}
	keys := append(append([]string{}, groups.Reads...), groups.Writes...)
	body, err := json.Marshal(keys)
	if err != nil {
		return "", err
	}
	var hit int
	r := tx.Table("canvas.collab_field_version AS field").
		Select("1").
		Joins("JOIN jsonb_array_elements_text(?::jsonb) AS touched(key) ON field.field_key = touched.key", platformdb.JSONB(body)).
		Where("field.document_id = ? AND field.epoch = ? AND field.last_seq > ?", row.DocumentID, row.Epoch, base).
		Where("NOT (field.actor_id = ? AND field.session_id = ? AND field.update_id IS NOT DISTINCT FROM ?::uuid)", actor, input.SessionID, input.Guard.AfterUpdateID).
		Limit(1).
		Scan(&hit)
	if r.Error != nil {
		return "", r.Error
	}
	if r.RowsAffected > 0 {
		return "FIELD_CONFLICT", nil
	}
	return "", nil
}

func writeYjsFieldVersions(tx *gorm.DB, actor, id uuid.UUID, input application.YjsUpdate, seq int64, groups *application.YjsConflictGroups) error {
	if len(groups.Writes) == 0 {
		return nil
	}
	rows := make([]collabFieldVersionRow, 0, len(groups.Writes))
	for _, key := range groups.Writes {
		rows = append(rows, collabFieldVersionRow{
			DocumentID: id,
			Epoch:      input.Epoch,
			FieldKey:   key,
			LastSeq:    seq,
			ActorID:    actor,
			SessionID:  input.SessionID,
			UpdateID:   input.UpdateID,
		})
	}
	return tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "document_id"}, {Name: "epoch"}, {Name: "field_key"}},
		DoUpdates: clause.AssignmentColumns([]string{"last_seq", "actor_id", "session_id", "update_id"}),
	}).CreateInBatches(&rows, 1000).Error
}
