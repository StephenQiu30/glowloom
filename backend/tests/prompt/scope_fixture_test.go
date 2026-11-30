package prompt_test

import (
	"gorm.io/gorm"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	promptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/postgres"
)

func preferenceStore(db *gorm.DB) *promptpg.Store {
	return promptpg.NewScopedStore(db, promptwire.SessionAccess)
}
