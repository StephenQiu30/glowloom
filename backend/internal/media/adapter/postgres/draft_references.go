package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// DraftReferences checks pinned media identities in the caller's project
// transaction. The caller has already authorized the project.
type DraftReferences struct{ tx *gorm.DB }

// NewDraftReferences binds reads to the caller's authorized transaction.
func NewDraftReferences(tx *gorm.DB) DraftReferences { return DraftReferences{tx: tx} }

type draftReferenceRow struct {
	ID                 uuid.UUID
	Revision           int64
	Kind               domain.Kind
	Status             domain.Status
	ModerationStatus   domain.ModerationStatus
	ContainsRealPerson bool
	ConsentRecordID    *uuid.UUID
}

func (r draftReferenceRow) referenceReviewPassed() bool {
	asset := domain.MediaAsset{Status: r.Status, ModerationStatus: r.ModerationStatus, ContainsRealPerson: r.ContainsRealPerson, ConsentRecordID: r.ConsentRecordID}
	return asset.ReferenceReviewPassed()
}

// LockReference checks the original revision and locks it until the caller
// commits. A draft may keep a pending asset that cannot yet be used to generate.
func (s DraftReferences) LockReference(ctx context.Context, project, id uuid.UUID, revision int64, kind domain.Kind, ready bool) error {
	var row draftReferenceRow
	read := s.tx.WithContext(ctx).
		Table("media.media_asset").
		Select("kind, status, moderation_status, revision, contains_real_person, consent_record_id").
		Where("id = ? AND project_id = ? AND NOT is_delete", id, project).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&row)
	if read.Error != nil {
		return read.Error
	}
	if read.RowsAffected != 1 || row.Kind != kind || row.Revision != revision || ready && !row.referenceReviewPassed() {
		return application.ErrNotFound
	}
	return nil
}

// HasUploadAttempt reads the actor's immutable receipt. The runtime role can
// insert and read receipts, so this lookup requires no mutable row lock.
func (s DraftReferences) HasUploadAttempt(ctx context.Context, project, actor, attempt uuid.UUID) (bool, error) {
	var marker int
	res := s.tx.WithContext(ctx).
		Model(&uploadRequestRecord{}).
		Select("1").
		Where("project_id = ? AND principal_id = ? AND request_key = ?", project, actor, attempt).
		Limit(1).
		Scan(&marker)
	return res.RowsAffected > 0, res.Error
}

// ResolveUpload recovers the current reference from an exact private receipt.
// A missing or deleted asset is absent. An existing asset must pass review.
func (s DraftReferences) ResolveUpload(ctx context.Context, project, actor, attempt uuid.UUID) (id uuid.UUID, revision int64, kind domain.Kind, err error) {
	var row draftReferenceRow
	read := s.tx.WithContext(ctx).
		Table("media.upload_request AS u").
		Select("m.id, m.revision, m.kind, m.status, m.moderation_status, m.contains_real_person, m.consent_record_id").
		Joins("JOIN media.media_asset AS m ON m.id = u.asset_id AND m.project_id = u.project_id").
		Where("u.project_id = ? AND u.principal_id = ? AND u.request_key = ? AND NOT m.is_delete", project, actor, attempt).
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "m"}}).
		Scan(&row)
	if read.Error != nil {
		return uuid.Nil, 0, "", read.Error
	}
	if read.RowsAffected == 0 {
		return uuid.Nil, 0, "", nil
	}
	if !row.referenceReviewPassed() || row.Revision < 1 {
		return uuid.Nil, 0, "", application.ErrNotFound
	}
	return row.ID, row.Revision, row.Kind, nil
}
