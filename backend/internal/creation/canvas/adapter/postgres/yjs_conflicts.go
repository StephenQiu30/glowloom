package postgres

import (
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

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
		if err := tx.Exec(`UPDATE canvas.collab_document SET guard_since=? WHERE document_id=?`, floor, row.DocumentID).Error; err != nil {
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
	var conflict bool
	if err := tx.Raw(`SELECT EXISTS(
SELECT 1 FROM canvas.collab_field_version AS field
JOIN jsonb_array_elements_text(?::jsonb) AS touched(key) ON field.field_key=touched.key
WHERE field.document_id=? AND field.epoch=? AND field.last_seq>?
AND NOT (field.actor_id=? AND field.session_id=? AND field.update_id IS NOT DISTINCT FROM ?::uuid)
)`, string(body), row.DocumentID, row.Epoch, base, actor, input.SessionID, input.Guard.AfterUpdateID).Scan(&conflict).Error; err != nil {
		return "", err
	}
	if conflict {
		return "FIELD_CONFLICT", nil
	}
	return "", nil
}

func writeYjsFieldVersions(tx *gorm.DB, actor, id uuid.UUID, input application.YjsUpdate, seq int64, groups *application.YjsConflictGroups) error {
	if len(groups.Writes) == 0 {
		return nil
	}
	keys, err := json.Marshal(groups.Writes)
	if err != nil {
		return err
	}
	return tx.Exec(`INSERT INTO canvas.collab_field_version(document_id,epoch,field_key,last_seq,actor_id,session_id,update_id)
SELECT ?,?,key,?,?,?,? FROM jsonb_array_elements_text(?::jsonb) AS fields(key)
ON CONFLICT(document_id,epoch,field_key) DO UPDATE SET last_seq=excluded.last_seq,
actor_id=excluded.actor_id,session_id=excluded.session_id,update_id=excluded.update_id`,
		id, input.Epoch, seq, actor, input.SessionID, input.UpdateID, string(keys)).Error
}
