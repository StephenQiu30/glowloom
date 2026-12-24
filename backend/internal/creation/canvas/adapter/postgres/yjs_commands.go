package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type saveReceiptRow struct {
	ActorID        uuid.UUID        `gorm:"column:actor_id"`
	IdemKey        uuid.UUID        `gorm:"column:idem_key"`
	DocumentID     uuid.UUID        `gorm:"column:document_id"`
	RequestHash    string           `gorm:"column:request_hash"`
	ResultRevision int64            `gorm:"column:result_revision"`
	ResponseBody   platformdb.JSONB `gorm:"column:response_body"`
}

func (saveReceiptRow) TableName() string { return "canvas.save_receipt" }

// HasAcceptedYjsCommand checks the stable writer and command across epochs.
// The caller has already authorized the canvas. The receipt outlives its nodes.
func (s *Store) HasAcceptedYjsCommand(ctx context.Context, actor, document, writer, command uuid.UUID) (bool, error) {
	var hit int
	r := s.db.WithContext(ctx).Table("canvas.collab_receipt").
		Select("1").
		Where("document_id = ? AND actor_id = ? AND session_id = ? AND update_id = ? AND response_body->>'status' = ?", document, actor, writer, command, "accepted").
		Limit(1).
		Scan(&hit)
	return r.RowsAffected > 0, r.Error
}

// CommitYjsCommands preserves atomicity for both independent callers and a
// transaction-bound Agent receipt adapter. No runtime RPC occurs under the lock.
func (s *Store) CommitYjsCommands(ctx context.Context, a identity.Principal, in application.PreparedYjsCommands) (application.YjsReceipt, error) {
	var receipt application.YjsReceipt
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		bound := *s
		bound.db = tx
		if in.Initialization != nil {
			if _, err := bound.InitializeYjs(ctx, a, in.Base, *in.Initialization); err != nil {
				return err
			}
		}
		var err error
		receipt, err = bound.CommitYjs(ctx, a, in.Base, in.Update, &in.Candidate, "")
		return err
	})
	return receipt, err
}

// AcceptProduction ties the stable semantic request hash to its Yjs receipt.
// Candidate generation happens before the document lock. A concurrent retry
// rechecks the durable receipt before treating a stale revision as a conflict.
func (s *Store) AcceptProduction(ctx context.Context, access application.AccessAdmission, runtime application.YjsCommandRuntime, input application.YjsCommandInput, raw []byte) (application.YjsReceipt, error) {
	var out application.YjsReceipt
	key := uuid.NewSHA1(access.DocumentID, []byte("production/"+input.SessionID.String()+"/"+input.CommandID.String()))
	hash := requestHash("canvas-production", raw)
	prepared, prepareErr := application.NewYjsService(s, runtime).PrepareCommands(ctx, access.Actor, access.DocumentID, input)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := IndependentProjectAccess(tx).AuthorizeProject(ctx, access.Actor, access.ProjectID, true); err != nil {
			return err
		}
		if err := lifecycleLock(tx, "production/"+key.String(), false); err != nil {
			return err
		}
		var prior struct {
			DocumentID   uuid.UUID
			RequestHash  string
			ResponseBody []byte
		}
		r := tx.Table("canvas.save_receipt").
			Select("document_id, request_hash, response_body").
			Where("actor_id = ? AND idem_key = ?", access.Actor.ID, key).
			Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 0 {
			if prior.DocumentID != access.DocumentID || prior.RequestHash != hash {
				return application.ErrYjsContention
			}
			return json.Unmarshal(prior.ResponseBody, &out)
		}
		if prepareErr != nil {
			return prepareErr
		}
		bound := *s
		bound.db = tx
		var err error
		out, err = application.NewYjsService(&bound, runtime).CommitCommands(ctx, access.Actor, prepared)
		if err != nil {
			return err
		}
		if out.Status != application.YjsReceiptStatusAccepted {
			return application.ErrYjsContention
		}
		out.Update = nil
		data, err := json.Marshal(out)
		if err != nil {
			return err
		}
		return tx.Create(&saveReceiptRow{
			ActorID:        access.Actor.ID,
			IdemKey:        key,
			DocumentID:     access.DocumentID,
			RequestHash:    hash,
			ResultRevision: int64(out.ContentRevision),
			ResponseBody:   platformdb.JSONB(data),
		}).Error
	})
	return out, err
}
