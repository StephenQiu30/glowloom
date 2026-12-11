package postgres

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// IndexTextSource processes the current attempt in a transaction after a live
// authorization decision. Revoked callers may only retire their own pending work.
func (s *TextSources) IndexTextSource(ctx context.Context, job TextIndexRequest, authorized bool) error {
	if job.OrgID == uuid.Nil || job.ProjectID == uuid.Nil || job.ActorID == uuid.Nil ||
		job.SourceID == uuid.Nil || job.VersionID == uuid.Nil || job.Attempt < 1 {
		return evidence.ErrInvalid
	}
	var asset TextAsset
	failure := "access_revoked"
	if authorized {
		var err error
		asset, err = s.lockTextAsset(ctx, job.OrgID, job.ProjectID, job.SourceID, true)
		if err != nil && !errors.Is(err, evidence.ErrSourceMissing) {
			return err
		}
		failure = ""
		if errors.Is(err, evidence.ErrSourceMissing) {
			failure = "source_unavailable"
		}
	}
	tx := s.tx.WithContext(ctx)
	var registered struct {
		Revision int64
		Hash     string
	}
	// Both rows guard the candidate decision. The Workspace project authorization already holds p.
	current := tx.Table("workspace.project_text_version AS v").Select("v.asset_revision AS revision, v.content_hash AS hash").
		Joins("JOIN workspace.project_text_source s ON s.id = v.source_id AND s.candidate_version_id = v.id AND NOT s.withdrawn").
		Joins("JOIN workspace.project p ON p.id = s.project_id").
		Where("p.org_id = ? AND s.project_id = ? AND s.id = ? AND v.id = ? AND v.requested_by = ? AND v.attempt = ? AND v.status = ?",
			job.OrgID, job.ProjectID, job.SourceID, job.VersionID, job.ActorID, job.Attempt, "queued").
		Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate, Table: clause.Table{Name: "s, v", Raw: true}}).
		Find(&registered)
	if current.Error != nil || current.RowsAffected == 0 {
		return current.Error
	}
	if failure == "" && (registered.Revision != asset.Revision || registered.Hash != asset.Hash) {
		failure = "source_changed"
	}
	if failure == "" {
		if strings.TrimSpace(asset.Body) == "" {
			failure = "empty_text"
		} else if err := insertTextChunks(tx, job.VersionID, asset.Body); err != nil {
			return err
		}
	}
	status := "ready"
	if failure != "" {
		status = "failed"
	}
	return tx.Table("workspace.project_text_version").Where("id = ?", job.VersionID).
		Updates(map[string]any{"status": status, "failure": failure}).Error
}

type textChunk struct {
	VersionID              uuid.UUID
	Part, StartPos, EndPos int
	Body                   string
}

func insertTextChunks(tx *gorm.DB, version uuid.UUID, body string) error {
	var chunks []textChunk
	walkTextChunks(body, func(part, start, end int, excerpt string) {
		chunks = append(chunks, textChunk{version, part, start, end, excerpt})
	})
	return tx.Table("workspace.project_text_chunk").CreateInBatches(chunks, 128).Error
}
