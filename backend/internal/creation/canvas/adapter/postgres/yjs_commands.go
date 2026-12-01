package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// HasAcceptedYjsCommand checks the stable writer and command across epochs.
// The caller has already authorized the canvas. The receipt outlives its nodes.
func (s *Store) HasAcceptedYjsCommand(ctx context.Context, actor, document, writer, command uuid.UUID) (bool, error) {
	var accepted bool
	err := s.db.WithContext(ctx).Raw(`SELECT EXISTS (
		SELECT 1 FROM canvas.collab_receipt WHERE document_id=? AND actor_id=? AND session_id=? AND update_id=?
		AND response_body->>'status'='accepted'
	)`, document, actor, writer, command).Scan(&accepted).Error
	return accepted, err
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
