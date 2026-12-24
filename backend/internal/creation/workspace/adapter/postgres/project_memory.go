package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const memoryColumns = "id,project_id,shot_id,key,revision,statement,withdrawn,confirmed_by,confirmed_at"

func memoryHeadsQuery(tx *gorm.DB, project uuid.UUID, shot *uuid.UUID) *gorm.DB {
	return tx.Table("workspace.project_memory_revision").
		Select("DISTINCT ON (key) "+memoryColumns).
		Where("project_id = ? AND shot_id IS NOT DISTINCT FROM CAST(? AS uuid)", project, shot).
		Order("key, revision DESC")
}

// ProjectMemoryVersion identifies the ordered active revision set by its immutable IDs.
func ProjectMemoryVersion(items []application.ProjectMemory) string {
	hash := sha256.New()
	for _, item := range items {
		_, _ = hash.Write(item.ID[:])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// ReadActiveProjectMemories reads only the heads of an already-authorized project.
// The caller holds the project lock through this read.
func ReadActiveProjectMemories(tx *gorm.DB, project uuid.UUID) ([]application.ProjectMemory, error) {
	return ReadActiveMemoriesForShot(tx, project, nil)
}

// ReadActiveMemoriesForShot returns the published values at this exact scope.
// The caller has already authorized the project and pinned a live shot, if any.
func ReadActiveMemoriesForShot(tx *gorm.DB, project uuid.UUID, shot *uuid.UUID) ([]application.ProjectMemory, error) {
	items := make([]application.ProjectMemory, 0)
	err := tx.Table("(?) AS heads", memoryHeadsQuery(tx, project, shot)).
		Where("NOT withdrawn").
		Order("key").
		Scan(&items).Error
	return items, err
}

func (s *Store) readMemory(ctx context.Context, actor identity.Principal, project uuid.UUID, fn func(*gorm.DB) error) error {
	if s == nil || s.db == nil || s.scopes == nil {
		return source.ErrProjectDependencyUnavailable
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access := NewScopedProjectContentAccessStore(tx, s.scopes(tx))
		if _, err := access.Authorize(ctx, actor, project, false); err != nil {
			return err
		}
		return fn(tx)
	})
}

// ListProjectMemories returns active decisions even for a read-only project member.
func (s *Store) ListProjectMemories(ctx context.Context, actor identity.Principal, project uuid.UUID, shot *uuid.UUID) (application.ProjectMemoryView, error) {
	var view application.ProjectMemoryView
	err := s.readMemory(ctx, actor, project, func(tx *gorm.DB) error {
		var err error
		if err := s.verifyMemoryShot(tx, project, shot); err != nil {
			return err
		}
		view.Items, err = ReadActiveMemoriesForShot(tx, project, shot)
		if err != nil {
			return err
		}
		// Check edit membership without upgrading the existing shared row lock.
		_, err = s.scopes(tx).Resolve(ctx, actor, actor.ScopeID, true)
		if errors.Is(err, identity.ErrForbidden) || errors.Is(err, source.ErrScopeNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		return tx.Table("workspace.project").Select("status = ?", "active").Where("id = ?", project).Scan(&view.CanEdit).Error
	})
	return view, err
}

// ProjectMemoryHistory pages immutable versions without changing the active value.
func (s *Store) ProjectMemoryHistory(ctx context.Context, actor identity.Principal, project uuid.UUID, shot *uuid.UUID, key string, before int64) ([]application.ProjectMemory, error) {
	items := make([]application.ProjectMemory, 0)
	err := s.readMemory(ctx, actor, project, func(tx *gorm.DB) error {
		if err := s.verifyMemoryShot(tx, project, shot); err != nil {
			return err
		}
		q := tx.Table("workspace.project_memory_revision").
			Select(memoryColumns).
			Where("project_id = ? AND shot_id IS NOT DISTINCT FROM CAST(? AS uuid) AND key = ?", project, shot, key)
		if before != 0 {
			q = q.Where("revision < ?", before)
		}
		return q.Order("revision DESC").Limit(30).Scan(&items).Error
	})
	return items, err
}

// ChangeProjectMemory appends one revision and its durable idempotency receipt.
func (s *Store) ChangeProjectMemory(ctx context.Context, actor identity.Principal, project uuid.UUID, key string, request uuid.UUID, input application.ProjectMemoryChange, now time.Time) (application.ProjectMemory, error) {
	var result application.ProjectMemory
	if input.ExpectedRevision == nil {
		return result, application.ErrInvalidProjectMemory
	}
	if s == nil || s.db == nil || s.scopes == nil {
		return result, source.ErrProjectDependencyUnavailable
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access := NewScopedProjectContentAccessStore(tx, s.scopes(tx))
		if _, err := access.Authorize(ctx, actor, project, true); err != nil {
			return err
		}
		if err := s.verifyMemoryShot(tx, project, input.ShotID); err != nil {
			return err
		}
		read := tx.Table("workspace.project_memory_revision").
			Select(memoryColumns).
			Where("project_id = ? AND confirmed_by = ? AND request_id = ?", project, actor.ID, request).
			Scan(&result)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected != 0 {
			if !sameMemoryShot(result.ShotID, input.ShotID) || result.Key != key || result.Revision-1 != *input.ExpectedRevision || result.Statement != input.Statement || result.Withdrawn != input.Withdraw {
				return source.ErrIdempotencyConflict
			}
			return nil
		}

		var current application.ProjectMemory
		if err := tx.Table("workspace.project_memory_revision").
			Select("revision, withdrawn").
			Where("project_id = ? AND shot_id IS NOT DISTINCT FROM CAST(? AS uuid) AND key = ?", project, input.ShotID, key).
			Order("revision DESC").
			Limit(1).
			Scan(&current).Error; err != nil {
			return err
		}
		if current.Revision != *input.ExpectedRevision || (input.Withdraw && (current.Revision == 0 || current.Withdrawn)) {
			return domain.ErrProjectRevisionConflict
		}
		if !input.Withdraw && (current.Revision == 0 || current.Withdrawn) {
			var count int64
			if err := tx.Table("(?) AS heads", memoryHeadsQuery(tx, project, input.ShotID)).
				Where("NOT withdrawn").
				Count(&count).Error; err != nil {
				return err
			}
			limit := application.MaxActiveProjectMemories
			if input.ShotID != nil {
				limit = application.MaxActiveShotMemories
			}
			if int(count) >= limit {
				return application.ErrProjectMemoryLimit
			}
		}
		rec := projectMemoryRevisionRecord{
			ID:          uuid.New(),
			ProjectID:   project,
			ShotID:      input.ShotID,
			Key:         key,
			Revision:    current.Revision + 1,
			Statement:   input.Statement,
			Withdrawn:   input.Withdraw,
			ConfirmedBy: actor.ID,
			ConfirmedAt: now,
			RequestID:   request,
		}
		if err := tx.Clauses(clause.Returning{}).Create(&rec).Error; err != nil {
			return err
		}
		result = application.ProjectMemory{
			ID:          rec.ID,
			ProjectID:   rec.ProjectID,
			ShotID:      rec.ShotID,
			Key:         rec.Key,
			Revision:    rec.Revision,
			Statement:   rec.Statement,
			Withdrawn:   rec.Withdrawn,
			ConfirmedBy: rec.ConfirmedBy,
			ConfirmedAt: rec.ConfirmedAt,
		}
		return nil
	})
	if err != nil {
		return application.ProjectMemory{}, fmt.Errorf("change project memory: %w", err)
	}
	return result, nil
}

// The owning project lock keeps canvas writers and confirmation ordered.
func (s *Store) verifyMemoryShot(tx *gorm.DB, project uuid.UUID, shot *uuid.UUID) error {
	if shot == nil {
		return nil
	}
	if s.shotExists == nil {
		return source.ErrProjectDependencyUnavailable
	}
	exists, err := s.shotExists(tx.Statement.Context, project, *shot)
	if err == nil && !exists {
		return source.ErrProjectNotFound
	}
	return err
}

func sameMemoryShot(first, second *uuid.UUID) bool {
	return first == nil && second == nil || first != nil && second != nil && *first == *second
}
