package identityruntime

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func canvasInvitationAccess(tx *gorm.DB) identity.CanvasInvitationAccess {
	return func(ctx context.Context, actor identity.Principal, id uuid.UUID, authorize bool) (identity.CanvasInvitationTarget, error) {
		target, org, err := pgcanvas.TeamInvitationCandidate(tx.WithContext(ctx), id)
		if err != nil || !authorize {
			return target, err
		}
		actor.OrgID, actor.ScopeID = org, target.ScopeID
		_, err = scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, actor, target.ProjectID, false)
		if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) {
			return identity.CanvasInvitationTarget{}, identity.ErrCanvasInvitationTarget
		}
		if err != nil {
			return identity.CanvasInvitationTarget{}, err
		}
		if err = pgcanvas.LockTeamInvitationCanvas(tx.WithContext(ctx), target); err != nil {
			return identity.CanvasInvitationTarget{}, err
		}
		return target, nil
	}
}

// StartCanvasInvitationCleanup removes expired recoverable links independently of mail delivery.
func StartCanvasInvitationCleanup(ctx context.Context, db *gorm.DB, logger *zap.Logger) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	store := pgidentity.NewStore(db)
	go func() {
		defer close(done)
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				batch, stop := context.WithTimeout(ctx, 5*time.Second)
				err := store.ExpireCanvasInvitationLinks(batch, now.UTC(), 200)
				stop()
				if err != nil && ctx.Err() == nil {
					logger.Warn("expired canvas invitation cleanup failed")
				}
			}
		}
	}()
	return func() { cancel(); <-done }
}
