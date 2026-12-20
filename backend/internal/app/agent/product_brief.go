package agent

import (
	"context"
	"encoding/hex"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// Products opens the workspace-owned catalog with project authorization.
func Products(db *gorm.DB) *workspacepg.ProductCatalog {
	return workspacepg.NewProductCatalog(db, scopewire.ProvideProjectContentAccess, packagingDigests)
}

func packagingDigests(ctx context.Context, tx *gorm.DB, project uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]workspacepg.PackagingImage, error) {
	assets, err := pgmedia.NewDeliveryAssets(tx).LockDeliveryAssets(ctx, project, ids)
	if err != nil {
		return nil, fmt.Errorf("lock product images: %w", err)
	}
	out := map[uuid.UUID]workspacepg.PackagingImage{}
	for id, a := range assets {
		if a.Kind != media.KindImage || !a.Ready || !a.Reusable || a.Revision < 1 || a.Content.SizeBytes <= 0 || len(a.Content.SHA256) != 64 {
			continue
		}
		if _, err := hex.DecodeString(a.Content.SHA256); err != nil {
			continue
		}
		out[id] = workspacepg.PackagingImage{Revision: a.Revision, SHA256: a.Content.SHA256}
	}
	return out, nil
}
