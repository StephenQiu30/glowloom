package postgres

import (
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
)

// SubjectSourceOutputs projects the completed legacy outputs initiated by the
// actor in candidate projects. The caller checks current project and asset access.
func SubjectSourceOutputs(tx *gorm.DB, actorID, orgID, scopeID uuid.UUID, projects *gorm.DB) *gorm.DB {
	inputText := tx.Table("operation.operation_input AS input").
		Select("string_agg(input.text_value, ' ' ORDER BY input.seq_no)").
		Where("input.operation_id = o.id AND input.is_delete = ?", false)
	upscaledCapabilities := []string{
		domain.CapabilityImageUpscale,
		domain.CapabilityVideoUpscale,
		domain.CapabilityImageSuperResolution,
		domain.CapabilityVideoSuperResolution,
	}
	return tx.Table("operation.operation AS o").
		Select(`output.id, o.project_id, p.org_id, output.media_asset_id, output.moderation_status,
			output.create_time, output.update_time, meta.revision, meta.favorite,
			(o.capability IN ? OR o.mode = ?) AS upscaled, (?) AS input_text`,
			upscaledCapabilities, domain.ModeSuperResolution, inputText).
		Joins("JOIN (?) AS p ON p.id = o.project_id", projects).
		Joins("JOIN operation.operation_output AS output ON output.operation_id = o.id AND output.project_id = o.project_id").
		Joins("LEFT JOIN operation.personal_history_record AS history ON history.operation_id = o.id AND history.actor_id = ? AND history.org_id = ? AND history.scope_id = ?", actorID, orgID, scopeID).
		Joins("LEFT JOIN operation.personal_history_output AS meta ON meta.operation_id = o.id AND meta.output_id = output.id AND meta.actor_id = ? AND meta.org_id = ? AND meta.scope_id = ?", actorID, orgID, scopeID).
		Where("o.id::text IN (?)", initiatedSubjectOperations(tx, actorID, orgID, projects)).
		Where("o.is_delete = ? AND o.status = ? AND o.origin IN ?", false, domain.StatusCompleted, []domain.Origin{domain.OriginPipeline, domain.OriginBatch, domain.OriginCanvas, domain.OriginAgent}).
		Where("output.kind = ? AND output.is_delete = ?", domain.OutputKindMedia, false).
		Where("history.deleted_at IS NULL AND meta.deleted_at IS NULL")
}

// initiatedSubjectOperations combines immutable receipts written by prompt submission
// and quote creation. The confirming actor is deliberately not an ownership source.
func initiatedSubjectOperations(tx *gorm.DB, actorID, orgID uuid.UUID, projects *gorm.DB) *gorm.DB {
	promptSubmissions := tx.Table("operation.prompt_submission AS ps").
		Select("ps.operation_id::text AS operation_id").
		Joins("JOIN operation.operation AS submitted ON submitted.id = ps.operation_id AND submitted.project_id = ps.project_id").
		Joins("JOIN (?) AS submitted_project ON submitted_project.id = ps.project_id", projects).
		Where("ps.actor_id = ?", actorID)
	quoteRequests := tx.Table("operation.quote_request AS qr")
	quoteOperation := quoteRequests.Select("qr.result ->> 'operation_id' AS operation_id").
		Where("qr.actor_id = ? AND qr.org_id = ?", actorID, orgID).
		Where("jsonb_typeof(qr.result -> 'operation_id') = ?", "string")
	quoteItems := tx.Table("operation.quote_request AS qr").
		Select("item ->> 'operation_id' AS operation_id").
		Joins("CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(qr.result -> 'items') = ? THEN qr.result -> 'items' ELSE '[]'::jsonb END) AS item", "array").
		Where("qr.actor_id = ? AND qr.org_id = ?", actorID, orgID).
		Where("jsonb_typeof(item -> 'operation_id') = ?", "string")
	return tx.Table("(?) AS source_operation_ids", gorm.Expr("(?) UNION (?) UNION (?)", promptSubmissions, quoteOperation, quoteItems))
}
