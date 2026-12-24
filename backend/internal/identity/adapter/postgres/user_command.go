package postgres

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ReadUserCommand is serialized by the existing platform-settings transaction lock.
func (t *governanceTx) ReadUserCommand(key uuid.UUID) (application.UserCommandReceipt, bool, error) {
	var row struct {
		RequestHash  string
		ResponseBody platformdb.JSONB
	}
	r := t.db.Table("infra.idempotency_record").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete", t.actor.ID, "account.command:"+key.String()).
		Scan(&row)
	var out application.UserCommandReceipt
	if r.Error != nil || r.RowsAffected == 0 {
		return out, false, r.Error
	}
	if err := json.Unmarshal(row.ResponseBody, &out); err != nil {
		return out, false, err
	}
	out.RequestHash = row.RequestHash
	return out, true, nil
}

// SaveUserCommand commits a receipt atomically with the mutation and governance event.
func (t *governanceTx) SaveUserCommand(receipt application.UserCommandReceipt, now time.Time) error {
	body, err := json.Marshal(receipt)
	if err != nil {
		return err
	}
	return t.db.Create(&idempotencyRecord{
		ID:           uuid.New(),
		ActorID:      t.actor.ID,
		IdemKey:      "account.command:" + receipt.RequestID.String(),
		RequestHash:  receipt.RequestHash,
		StatusCode:   204,
		ResponseBody: platformdb.JSONB(body),
		ExpiresAt:    now.Add(24 * time.Hour),
		CreateTime:   now,
		UpdateTime:   now,
	}).Error
}
