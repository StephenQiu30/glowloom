package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ProjectRetentionStore clears private drafts in an already-authorized retention transaction.
type ProjectRetentionStore struct{ tx *gorm.DB }

// NewProjectRetentionStore binds the caller's project deletion batch lock.
func NewProjectRetentionStore(tx *gorm.DB) *ProjectRetentionStore {
	return &ProjectRetentionStore{tx: tx}
}

// ClearProjectContent discards draft payloads but retains idempotency metadata.
func (s *ProjectRetentionStore) ClearProjectContent(ctx context.Context, project uuid.UUID) error {
	if s == nil || s.tx == nil || project == uuid.Nil {
		return fmt.Errorf("invalid prompt retention binding")
	}
	if err := s.tx.WithContext(ctx).Where("project_id = ?", project).Delete(&promptDraftRow{}).Error; err != nil {
		return fmt.Errorf("clear expired prompt draft: %w", err)
	}
	if err := s.tx.WithContext(ctx).Table("workspace.prompt_draft_receipt").Where("project_id = ?", project).
		Update("response", platformdb.JSONB(`{"retention_expired":true}`)).Error; err != nil {
		return fmt.Errorf("clear expired prompt receipt payload: %w", err)
	}
	return nil
}
