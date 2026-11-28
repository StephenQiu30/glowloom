package postgres

import (
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// GeneratedMediaPersistence owns the Operation records used by the legacy media
// worker. Every query uses the caller's transaction so asset and output changes
// commit together.
type GeneratedMediaPersistence struct{}

// IngestActor identifies the confirmer whose current project authority must be checked.
func (GeneratedMediaPersistence) IngestActor(tx *gorm.DB, id uuid.UUID) (media.Actor, uuid.UUID, error) {
	var record struct {
		ProjectID, OrgID uuid.UUID
		ConfirmedBy      *uuid.UUID
	}
	read := tx.Table("operation.operation AS o").
		Select("o.project_id, o.confirmed_by, p.org_id").
		Joins("JOIN workspace.project AS p ON p.id = o.project_id").
		Where("o.id = ? AND NOT o.is_delete", id).
		Take(&record)
	if read.Error != nil {
		return media.Actor{}, uuid.Nil, read.Error
	}
	if record.ConfirmedBy == nil {
		return media.Actor{}, uuid.Nil, gorm.ErrRecordNotFound
	}
	return media.Actor{ID: *record.ConfirmedBy, OrgID: record.OrgID}, record.ProjectID, nil
}

// IngestSource projects the frozen source settings needed before reading bytes.
// Original delivery runs this query after its own accepted-request check.
func (GeneratedMediaPersistence) IngestSource(tx *gorm.DB, id uuid.UUID, original bool) (media.SourceOperation, error) {
	var source media.SourceOperation
	read := tx.Table("operation.operation AS o").
		Select("o.id, o.project_id, provider.key AS provider_key, profile.model_key, o.region, project.aspect_ratio, capability.output_type AS output_kind, o.create_time").
		Joins("JOIN workspace.project AS project ON project.id = o.project_id").
		Joins("JOIN catalog.model_profile_version AS version ON version.id = o.model_profile_version_id").
		Joins("JOIN catalog.model_profile AS profile ON profile.id = version.model_profile_id").
		Joins("JOIN catalog.capability AS capability ON capability.key = profile.capability").
		Joins("JOIN catalog.provider AS provider ON provider.id = profile.provider_id").
		Where("o.id = ? AND (o.status = ? OR ?) AND NOT o.is_delete AND NOT project.is_delete AND NOT version.is_delete AND NOT profile.is_delete AND NOT provider.is_delete", id, domain.StatusIngesting, original).
		Take(&source)
	return source, read.Error
}

// LockIngestSource locks the live operation and reports whether it can accept
// new outputs. A caller may check for an existing output before using the verdict.
func (GeneratedMediaPersistence) LockIngestSource(tx *gorm.DB, id, projectID uuid.UUID, original bool) (uuid.UUID, bool, error) {
	var source struct {
		ProjectID uuid.UUID
		Status    domain.Status
	}
	query := tx.Table("operation.operation").
		Select("project_id", "status").
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("id = ? AND NOT is_delete", id)
	if projectID != uuid.Nil {
		query = query.Where("project_id = ?", projectID)
	}
	if err := query.Take(&source).Error; err != nil {
		return uuid.Nil, false, err
	}
	canIngest := source.Status == domain.StatusIngesting
	if original {
		canIngest = slices.Contains(originalDeliveryStates[:], source.Status)
	}
	return source.ProjectID, canIngest, nil
}

// MediaOutputs projects undeleted outputs with the keys and review facts needed
// to join them to the owning asset in the same SQL statement.
func (GeneratedMediaPersistence) MediaOutputs(tx *gorm.DB) *gorm.DB {
	return tx.Table("operation.operation_output").
		Select("id", "project_id", "operation_id", "seq_no", "media_asset_id", "moderation_status", "moderation_reason").
		Where("kind = ? AND NOT is_delete", domain.OutputKindMedia)
}

// InsertMediaOutput registers a pending output for a newly stored asset.
func (GeneratedMediaPersistence) InsertMediaOutput(tx *gorm.DB, id, projectID, operationID, assetID uuid.UUID, seq int) error {
	return tx.Table("operation.operation_output").Create(map[string]any{
		"id": id, "project_id": projectID, "operation_id": operationID, "seq_no": seq,
		"kind": domain.OutputKindMedia, "media_asset_id": assetID, "moderation_status": mediadomain.ModerationPending,
	}).Error
}

// ReviewMediaOutput records the review on the exact still-pending output.
func (GeneratedMediaPersistence) ReviewMediaOutput(tx *gorm.DB, operationID, id uuid.UUID, status mediadomain.ModerationStatus, reason string, now time.Time) (bool, error) {
	var reasonValue any
	if reason != "" {
		reasonValue = reason
	}
	write := tx.Table("operation.operation_output").
		Where("id = ? AND operation_id = ? AND moderation_status = ? AND NOT is_delete", id, operationID, mediadomain.ModerationPending).
		Updates(map[string]any{"moderation_status": status, "moderation_reason": reasonValue, "update_time": now})
	return write.RowsAffected == 1, write.Error
}
