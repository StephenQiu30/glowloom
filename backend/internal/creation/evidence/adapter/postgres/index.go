package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// ScriptIndexTask identifies the existing media worker's script indexing task.
const ScriptIndexTask = "script.evidence_index"

// ScriptIndexRequest carries only the exact adopted version and its initiator.
type ScriptIndexRequest struct {
	ActorID   uuid.UUID `json:"actor_id"`
	OrgID     uuid.UUID `json:"org_id"`
	ProjectID uuid.UUID `json:"project_id"`
	VersionID uuid.UUID `json:"version_id"`
}

// BusinessID is stable per immutable version and initiator.
func (r ScriptIndexRequest) BusinessID() string {
	return r.VersionID.String() + "/" + r.ActorID.String()
}

// ScheduleScriptIndex inserts an idempotent task without blocking for object reads.
func ScheduleScriptIndex(ctx context.Context, tx *gorm.DB, r ScriptIndexRequest, now time.Time) error {
	return taskruntime.EnqueueReference(ctx, tx, ScriptIndexTask, r.BusinessID(), now, r)
}

// SearchWithScriptIndex searches an authorized project and queues missing source text
// in the caller's transaction, so both human and Agent readers see the same coverage.
func SearchWithScriptIndex(ctx context.Context, tx *gorm.DB, actor, org, project uuid.UUID, q evidence.Query) (evidence.Result, error) {
	result, err := Search(tx, project, q)
	if err != nil || q.ShotID != nil {
		return result, err
	}
	version, err := PendingScriptIndex(tx, project)
	if err != nil {
		return evidence.Result{}, err
	}
	if version != uuid.Nil {
		result.ScriptIndexPending = true
		if err := ScheduleScriptIndex(ctx, tx, ScriptIndexRequest{ActorID: actor, OrgID: org, ProjectID: project, VersionID: version}, time.Now()); err != nil {
			return evidence.Result{}, err
		}
	}
	return result, nil
}

// PendingScriptIndex locates an old adopted version that still needs indexing.
func PendingScriptIndex(tx *gorm.DB, project uuid.UUID) (uuid.UUID, error) {
	var row struct{ AdoptedVersionID uuid.UUID }
	err := tx.Table("script.project_state AS s").
		Select("s.adopted_version_id").
		Where("s.project_id = ? AND s.adopted_version_id IS NOT NULL", project).
		Where("NOT EXISTS (SELECT 1 FROM workspace.script_evidence_index i WHERE i.project_id = s.project_id AND i.version_id = s.adopted_version_id)").
		Scan(&row).Error
	return row.AdoptedVersionID, err
}

// ScriptChunk is a bounded passage at exact source-local character offsets.
type ScriptChunk struct {
	ProjectID uuid.UUID
	VersionID uuid.UUID
	SourceID  uuid.UUID
	Part      int
	StartPos  int
	EndPos    int
	Body      string
}

// ScriptChunks deterministically segments text with a 200-character overlap.
func ScriptChunks(r ScriptIndexRequest, source uuid.UUID, plain string) []ScriptChunk {
	var result []ScriptChunk
	walkTextChunks(plain, func(part, start, end int, body string) {
		result = append(result, ScriptChunk{r.ProjectID, r.VersionID, source, part, start, end, body})
	})
	return result
}

func walkTextChunks(plain string, yield func(part, start, end int, body string)) {
	runes := []rune(plain)
	for start, part := 0, 1; start < len(runes); start, part = start+1000, part+1 {
		end := min(len(runes), start+1200)
		yield(part, start, end, string(runes[start:end]))
		if end == len(runes) {
			break
		}
	}
}

type scriptEvidenceIndexRow struct {
	ProjectID uuid.UUID `gorm:"column:project_id"`
	VersionID uuid.UUID `gorm:"column:version_id"`
}

func (scriptEvidenceIndexRow) TableName() string { return "workspace.script_evidence_index" }

// PublishScriptIndex activates a complete batch atomically under the owning
// project lock. A duplicate batch cannot overwrite current or newer content.
func PublishScriptIndex(tx *gorm.DB, r ScriptIndexRequest, chunks []ScriptChunk) error {
	var present int
	head := tx.Table("script.project_state").Select("1").
		Where("project_id = ? AND org_id = ? AND adopted_version_id = ?", r.ProjectID, r.OrgID, r.VersionID).
		Scan(&present)
	if head.Error != nil || head.RowsAffected == 0 {
		return head.Error
	}
	activated := tx.Clauses(clause.OnConflict{DoNothing: true}).
		Create(&scriptEvidenceIndexRow{ProjectID: r.ProjectID, VersionID: r.VersionID})
	if activated.Error != nil || activated.RowsAffected == 0 {
		return activated.Error
	}
	if len(chunks) > 0 {
		if err := tx.Table("workspace.script_evidence_chunk").Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(chunks, 128).Error; err != nil {
			return err
		}
	}
	return tx.Where("project_id = ? AND version_id <> ?", r.ProjectID, r.VersionID).
		Delete(&scriptEvidenceIndexRow{}).Error
}
