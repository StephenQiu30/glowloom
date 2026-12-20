package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// ActiveProjectVersion identifies the current evidence of a project authorized
// by the caller using the published version of each projected evidence chunk.
func ActiveProjectVersion(ctx context.Context, db *gorm.DB, projectID uuid.UUID) (string, error) {
	var versions []string
	if err := db.WithContext(ctx).Raw(`SELECT version FROM workspace.current_project_evidence WHERE project_id=?
 UNION SELECT signature FROM script.occurrence_revision WHERE project_id=? ORDER BY 1`, projectID, projectID).Scan(&versions).Error; err != nil {
		return "", fmt.Errorf("read project evidence revisions: %w", err)
	}
	if len(versions) == 0 {
		return "", nil
	}
	h := sha256.New()
	for _, version := range versions {
		_, _ = fmt.Fprintln(h, version)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
