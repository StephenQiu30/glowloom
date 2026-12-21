package scope

import (
	"context"
	"errors"

	"gorm.io/gorm"

	source "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// PreviewAccess obtains current authority on demand. The selected asset may be a
// frozen reference owned elsewhere; its caller's space determines preview policy.
func PreviewAccess(db *gorm.DB, principal func(mediaapp.Actor) identity.Principal) mediaapp.PreviewAccess {
	return func(ctx context.Context, actor mediaapp.Actor) (bool, error) {
		scope, err := ProvideRequestScopeAccess(db).Resolve(ctx, principal(actor), actor.ScopeID, false)
		if err != nil {
			switch {
			case errors.Is(err, identity.ErrSessionInvalid):
				return true, mediaapp.ErrSessionInvalid
			case errors.Is(err, source.ErrScopeNotFound):
				return true, mediaapp.ErrNotFound
			default:
				return true, err
			}
		}
		if scope.PhysicalScopeID != actor.OrgID || scope.ID != actor.ScopeID {
			return true, mediaapp.ErrForbidden
		}
		return scope.ReadOnly, nil
	}
}
