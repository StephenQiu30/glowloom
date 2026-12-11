package media

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
)

type evidenceTextLibrary struct{ tx *gorm.DB }

// NewEvidenceTextSources binds Evidence to the Media facts it needs in this transaction.
func NewEvidenceTextSources(tx *gorm.DB) *evidencepg.TextSources {
	return evidencepg.NewTextSources(tx, evidenceTextLibrary{tx: tx})
}

func (m evidenceTextLibrary) VisibleTextIDs(ctx context.Context, org, project uuid.UUID) *gorm.DB {
	return pgmedia.ProjectLibraryTextIDs(ctx, m.tx, org, project)
}

func (m evidenceTextLibrary) LockText(ctx context.Context, org, project, id uuid.UUID, withBody bool) (evidencepg.TextAsset, bool, error) {
	row, found, err := pgmedia.LockProjectLibraryText(ctx, m.tx, org, project, id, withBody)
	return evidencepg.TextAsset{Revision: row.Revision, Title: row.Title, Hash: row.Hash, Body: row.Body}, found, err
}
