package postgres

import (
	"errors"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// IndexTextSource processes the current attempt in a transaction after a live
// authorization decision. Revoked callers may only retire their own pending work.
func IndexTextSource(tx *gorm.DB, job TextIndexRequest, authorized bool) error {
	if job.OrgID == uuid.Nil || job.ProjectID == uuid.Nil || job.ActorID == uuid.Nil ||
		job.SourceID == uuid.Nil || job.VersionID == uuid.Nil || job.Attempt < 1 {
		return evidence.ErrInvalid
	}
	var asset textAsset
	failure := "access_revoked"
	if authorized {
		var err error
		asset, err = lockTextAsset(tx, job.OrgID, job.ProjectID, job.SourceID)
		if err != nil && !errors.Is(err, evidence.ErrSourceMissing) {
			return err
		}
		failure = ""
		if errors.Is(err, evidence.ErrSourceMissing) {
			failure = "source_unavailable"
		}
	}
	var registered textAsset
	current := tx.Raw(`SELECT v.asset_revision AS revision,v.content_hash AS hash FROM workspace.project_text_version v
		JOIN workspace.project_text_source s ON s.id=v.source_id AND s.candidate_version_id=v.id AND NOT s.withdrawn
		JOIN workspace.project p ON p.id=s.project_id
		WHERE p.org_id=? AND s.project_id=? AND s.id=? AND v.id=? AND v.requested_by=? AND v.attempt=?
		  AND v.status='queued' FOR UPDATE OF s,v`, job.OrgID, job.ProjectID, job.SourceID, job.VersionID, job.ActorID, job.Attempt).Scan(&registered)
	if current.Error != nil || current.RowsAffected == 0 {
		return current.Error
	}
	if failure == "" && (registered.Revision != asset.Revision || registered.Hash != asset.Hash) {
		failure = "source_changed"
	}
	if failure == "" {
		var body string
		if err := tx.Raw("SELECT plain_text FROM media.library_item WHERE id=?", job.SourceID).Scan(&body).Error; err != nil {
			return err
		}
		if strings.TrimSpace(body) == "" {
			failure = "empty_text"
		} else {
			if err := insertTextChunks(tx, job.VersionID, body); err != nil {
				return err
			}
		}
	}
	status := "ready"
	if failure != "" {
		status = "failed"
	}
	return tx.Exec("UPDATE workspace.project_text_version SET status=?,failure=? WHERE id=?", status, failure, job.VersionID).Error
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
