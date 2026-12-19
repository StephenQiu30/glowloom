package routerfixture

import (
	"context"
	"errors"
	"fmt"
	"time"

	canvaswire "github.com/StephenQiu30/glowloom-server/backend/internal/app/canvas"
	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
	application "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
)

// CanvasYjs binds the editor's scoped store to the same runtime used by Agent tools.
func CanvasYjs(db *gorm.DB, runtime application.YjsRuntime) *application.YjsService {
	return application.NewYjsService(workspaceCanvasStore(db), runtime)
}

func (fixture) Workspace(store *pgworkspace.Store, db *gorm.DB) *pgworkspace.Store {
	return Workspace(store, db)
}

// Workspace supplies Canvas rows for single-database integration tests.
func Workspace(store *pgworkspace.Store, db *gorm.DB) *pgworkspace.Store {
	return store.WithFixtureCanvas(func(tx *gorm.DB, doc, project uuid.UUID, name string) error {
		result := tx.Exec(`INSERT INTO canvas.document(id,project_id,name,viewport) VALUES(?,?,?, '{"x":0,"y":0,"zoom":1}'::jsonb)`, doc, project, name)
		if result.Error != nil {
			return fmt.Errorf("insert initial canvas: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return fmt.Errorf("insert initial canvas: inserted %d rows", result.RowsAffected)
		}

		return nil
	}).WithShotReader(func(ctx context.Context, project, shot uuid.UUID) (bool, error) {
		var exists bool
		err := db.WithContext(ctx).Raw(`SELECT EXISTS (
		SELECT 1 FROM canvas.node n JOIN canvas.document d ON d.id=n.document_id AND NOT d.is_delete
		WHERE d.project_id=? AND NOT n.is_delete AND n.node_type='storyboard'
		  AND n.config#>'{storyboard,shots}' @> jsonb_build_array(jsonb_build_object('id',?::text))
	)`, project, shot.String()).Scan(&exists).Error

		return exists, err
	})
}

type assetAccess struct {
	canvaswire.AssetAccess
	tx *gorm.DB
}

// AssetCreationAuthority binds the single-database fixture to the test transaction.
func AssetCreationAuthority(tx *gorm.DB) application.AssetCreationAccess {
	return assetAccess{canvaswire.AssetCreationAuthority(tx), tx}
}
func (a assetAccess) CreateAssetProject(ctx context.Context, actor identity.Principal, key uuid.UUID, name string) (application.AssetProject, error) {
	project, err := workspaceapp.NewCreateProjectCommand(Workspace(workspacewire.ProvideWorkspaceLifecycleStore(a.tx), a.tx), time.Now).ExecuteIdempotent(ctx, actor, key, workspacesource.CreateProjectInput{Name: name, AspectRatio: "16:9", StyleType: "realistic", RequestID: key.String()})
	if errors.Is(err, workspacesource.ErrIdempotencyConflict) {
		return application.AssetProject{}, application.ErrIdempotencyConflict
	}
	if err != nil {
		return application.AssetProject{}, err
	}
	return application.AssetProject{ProjectID: project.ID, CanvasID: project.CanvasID}, nil
}
