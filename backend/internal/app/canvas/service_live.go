package canvas

import (
	"context"
	"net/http"

	"github.com/google/uuid"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvaslive "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

// NewIndependentLive wires the existing collaboration protocol to Canvas's
// own database and Backend's project authority.
func NewIndependentLive(origin string, store *pgcanvas.Store, runtime app.YjsCommandRuntime, authority *AuthorityClient) *canvaslive.Handler {
	return canvaslive.NewHandler(nil, origin).WithYjs(app.NewYjsService(store, runtime)).
		WithAdmission(func(ctx context.Context, r *http.Request, document, scope uuid.UUID, csrf string) (app.AccessAdmission, error) {
			project, err := store.DocumentProject(ctx, document)
			if err != nil {
				return app.AccessAdmission{}, err
			}
			return authority.AuthorizeProjectSocket(ctx, r, document, project, scope, csrf)
		})
}
