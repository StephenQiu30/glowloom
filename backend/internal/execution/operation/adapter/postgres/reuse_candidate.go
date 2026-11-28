package postgres

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const reuseSearchPageSize = 16

type reuseCandidate struct {
	ID        uuid.UUID
	CreatedAt time.Time
	AssetID   *uuid.UUID
}

// FindReusableCompleted finds a completed operation with the same frozen input
// in the actor's active project. Every retained output and linked media asset
// must still be usable; confirmation must recheck this mutable state.
func (s *Store) FindReusableCompleted(ctx context.Context, actor identityapp.Principal, projectID uuid.UUID, inputHash string) (uuid.UUID, error) {
	if s == nil || s.db == nil {
		return uuid.Nil, ErrUnavailable
	}
	if projectID == uuid.Nil || strings.TrimSpace(inputHash) == "" {
		return uuid.Nil, ErrNotFound
	}
	var candidateID uuid.UUID
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireProject(tx, actor, projectID, false); err != nil {
			return err
		}
		var cursor reuseCandidate
		for {
			page, err := readReuseCandidates(tx, projectID, actor.OrgID, inputHash, cursor)
			if err != nil {
				return err
			}
			if len(page) == 0 {
				return ErrNotFound
			}
			var assetIDs []uuid.UUID
			for _, candidate := range page {
				if candidate.AssetID != nil {
					assetIDs = append(assetIDs, *candidate.AssetID)
				}
			}
			assets, err := s.readDeliveryAssets(tx, projectID, assetIDs)
			if err != nil {
				return err
			}
			unavailable := make(map[uuid.UUID]bool)
			for _, candidate := range page {
				if candidate.AssetID != nil && !assets[*candidate.AssetID].Reusable {
					unavailable[candidate.ID] = true
				}
			}
			for _, candidate := range page {
				if !unavailable[candidate.ID] {
					candidateID = candidate.ID
					return nil
				}
			}
			cursor = page[len(page)-1]
		}
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("find reusable operation: %w", err)
	}
	return candidateID, nil
}

// readReuseCandidates ranks complete Operation output sets before consulting Media.
// Page by operation, so every result set stays together across pages.
func readReuseCandidates(tx *gorm.DB, projectID, orgID uuid.UUID, inputHash string, cursor reuseCandidate) ([]reuseCandidate, error) {
	var page []reuseCandidate
	err := tx.Raw(`
		WITH candidates AS (
			SELECT o.id,o.create_time
			FROM operation.operation AS o
			JOIN workspace.project AS p ON p.id = o.project_id
			WHERE o.project_id = ?::uuid AND o.input_hash = ? AND o.origin<>'agent'
			  AND o.status = 'completed' AND NOT o.is_delete
			  AND p.org_id = ?::uuid AND p.status = 'active' AND NOT p.is_delete
			  AND (? OR (o.create_time,o.id) < (?::timestamptz,?::uuid))
			  AND EXISTS (
			    SELECT 1 FROM operation.operation_output AS output
			    WHERE output.project_id = o.project_id AND output.operation_id = o.id
			    GROUP BY output.operation_id
			    HAVING count(*) = o.output_count
			       AND count(*) FILTER (WHERE output.is_delete) = 0
			       AND min(output.seq_no) = 0
			       AND max(output.seq_no) = o.output_count - 1
			  )
			  AND NOT EXISTS (
			    SELECT 1
			    FROM operation.operation_output AS output
			    WHERE output.project_id = o.project_id AND output.operation_id = o.id
			      AND (
			        output.is_delete OR output.moderation_status NOT IN ('passed', 'skipped')
			        OR (output.kind = 'media' AND output.media_asset_id IS NULL)
			      )
			  )
			ORDER BY o.create_time DESC, o.id DESC
			LIMIT ?
		)
		SELECT c.id,c.create_time AS created_at,o.media_asset_id AS asset_id
		FROM candidates c LEFT JOIN operation.operation_output o ON o.operation_id=c.id AND o.project_id=? AND o.kind='media'
		ORDER BY c.create_time DESC,c.id DESC,o.seq_no
	`, projectID, inputHash, orgID, cursor.ID == uuid.Nil, cursor.CreatedAt, cursor.ID, reuseSearchPageSize, projectID).Scan(&page).Error
	if err != nil {
		return nil, fmt.Errorf("query reuse candidates: %w", err)
	}
	return page, nil
}
