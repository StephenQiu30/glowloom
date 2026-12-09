package identityruntime

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CanvasBindingReader resolves a live document in the owning Canvas service.
type CanvasBindingReader interface {
	ReadDocumentBinding(context.Context, uuid.UUID) (canvas.Location, error)
}

func serviceCanvasInvitationAccess(tx *gorm.DB, bindings CanvasBindingReader) identity.CanvasInvitationAccess {
	return func(ctx context.Context, actor identity.Principal, id uuid.UUID, authorize bool) (identity.CanvasInvitationTarget, error) {
		if bindings == nil {
			return identity.CanvasInvitationTarget{}, identity.ErrRegistrationUnavailable
		}
		binding, err := bindings.ReadDocumentBinding(ctx, id)
		if errors.Is(err, canvas.ErrNotFound) {
			return identity.CanvasInvitationTarget{}, identity.ErrCanvasInvitationTarget
		}
		if err != nil {
			return identity.CanvasInvitationTarget{}, err
		}
		var workspace struct{ TeamID, OrgID uuid.UUID }
		row := tx.WithContext(ctx).Raw(`SELECT s.team_id,p.org_id
FROM workspace.project p JOIN workspace.creation_scope s ON s.id=p.owner_scope_id AND s.kind='team'
WHERE p.id=? AND p.owner_scope_id=? AND NOT p.is_delete AND p.status IN ('active','archived')`, binding.ProjectID, binding.ScopeID).Scan(&workspace)
		if row.Error != nil {
			return identity.CanvasInvitationTarget{}, row.Error
		}
		if row.RowsAffected != 1 || workspace.TeamID == uuid.Nil {
			return identity.CanvasInvitationTarget{}, identity.ErrCanvasInvitationTarget
		}
		target := identity.CanvasInvitationTarget{TeamID: workspace.TeamID, CanvasInvitationDestination: identity.CanvasInvitationDestination{
			CanvasID: id, ProjectID: binding.ProjectID, ScopeID: binding.ScopeID,
		}}
		if authorize {
			actor.OrgID, actor.ScopeID = workspace.OrgID, target.ScopeID
			_, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, actor, target.ProjectID, false)
			if errors.Is(err, workspacesource.ErrScopeNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) {
				return identity.CanvasInvitationTarget{}, identity.ErrCanvasInvitationTarget
			}
			if err != nil {
				return identity.CanvasInvitationTarget{}, err
			}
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
