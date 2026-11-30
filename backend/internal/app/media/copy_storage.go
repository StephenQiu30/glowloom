package media

import (
	"gorm.io/gorm"

	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	pgtool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/postgres"
)

// NewRoutedProjectCopyStore binds Media copy persistence to the Workspace cleanup phase.
func NewRoutedProjectCopyStore(tx *gorm.DB, scopes pgmedia.ScopeAccessFactory) *pgmedia.ProjectCopyStore {
	return pgmedia.NewScopedProjectCopyStore(tx, scopes).WithRoutedStorage(NewStorageCleanupRoutes)
}

// NewStorageCleanupRoutes binds owner policy to the same storage transaction.
func NewStorageCleanupRoutes(db *gorm.DB) *pgmedia.StorageRoutes {
	return pgmedia.NewStorageRoutes(db).
		WithScriptRemovalCheck(pgscript.CheckPrivateSourceRemoval).
		WithCopyCleanupCheck(pgworkspace.LockPrivateCopyCleanup).
		WithDepthRemovalCheck(pgtool.DepthBlocksStorageRemoval)
}
