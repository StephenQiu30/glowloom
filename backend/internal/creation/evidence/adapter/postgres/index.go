package postgres

import (
	"context"
	"errors"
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
	AnalysisOnly bool      `json:"analysis_only,omitempty"`
	Repair       bool      `json:"repair,omitempty"`
	ActorID      uuid.UUID `json:"actor_id"`
	OrgID        uuid.UUID `json:"org_id"`
	ProjectID    uuid.UUID `json:"project_id"`
	VersionID    uuid.UUID `json:"version_id"`
}

// BusinessID is stable per immutable version and initiator.
func (r ScriptIndexRequest) BusinessID() string {
	key := r.VersionID.String() + "/" + r.ActorID.String()
	if r.AnalysisOnly {
		return key + "/analysis"
	}
	if r.Repair {
		// A completed legacy task still owns the original idempotency key.
		return key + "/adopted-passages"
	}
	return key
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
	pending, err := pendingScriptIndex(tx, project)
	if err != nil {
		return evidence.Result{}, err
	}
	version := pending.AdoptedVersionID
	result.ScriptIndexPending = version != uuid.Nil
	if version == uuid.Nil {
		version, err = PendingAnalysis(tx, project)
		if err != nil {
			return evidence.Result{}, err
		}
	}
	if version != uuid.Nil {
		if err := ScheduleScriptIndex(ctx, tx, ScriptIndexRequest{
			ActorID: actor, OrgID: org, ProjectID: project, VersionID: version,
			AnalysisOnly: !result.ScriptIndexPending, Repair: pending.Ready,
		}, time.Now()); err != nil {
			return evidence.Result{}, err
		}
	}
	return result, nil
}

// PendingScriptIndex locates an old adopted version that still needs indexing.
func PendingScriptIndex(tx *gorm.DB, project uuid.UUID) (uuid.UUID, error) {
	row, err := pendingScriptIndex(tx, project)
	return row.AdoptedVersionID, err
}

type scriptIndexState struct {
	AdoptedVersionID uuid.UUID
	Ready            bool
	Missing          bool
}

func pendingScriptIndex(tx *gorm.DB, project uuid.UUID) (scriptIndexState, error) {
	// Older workers published ready indexes after skipping draft sources.
	// Each source is committed atomically, so part 1 proves its presence.
	missing := tx.Table("script.script_source AS src").Select("1").
		Joins("LEFT JOIN workspace.script_evidence_chunk c ON c.project_id=v.project_id AND c.version_id=v.id AND c.source_id=src.id AND c.part=1").
		Where("src.org_id=v.org_id AND src.project_id=v.project_id AND src.id=ANY(v.source_ids)").
		Where("src.char_count > 0 AND c.source_id IS NULL")
	var row scriptIndexState
	err := tx.Table("script.project_state AS s").
		Select("s.adopted_version_id, COALESCE(i.ready,false) AS ready, EXISTS (?) AS missing", missing).
		Joins("JOIN script.script_version v ON v.project_id=s.project_id AND v.org_id=s.org_id AND v.id=s.adopted_version_id").
		Joins("LEFT JOIN workspace.script_evidence_index i ON i.project_id=v.project_id AND i.version_id=v.id").
		Where("s.project_id = ?", project).
		Scan(&row).Error
	if row.Ready && !row.Missing {
		return scriptIndexState{}, err
	}
	return row, err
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
	Ready     bool      `gorm:"column:ready"`
	ProjectID uuid.UUID `gorm:"column:project_id"`
	VersionID uuid.UUID `gorm:"column:version_id"`
}

func (scriptEvidenceIndexRow) TableName() string { return "workspace.script_evidence_index" }

// StagedSources returns completed source transactions only. A partial batch
// remains invisible to both human and agent evidence queries.
func StagedSources(tx *gorm.DB, r ScriptIndexRequest) (map[uuid.UUID]bool, error) {
	var ids []uuid.UUID
	err := tx.Table("workspace.script_evidence_chunk").Where("project_id=? AND version_id=? AND part=1", r.ProjectID, r.VersionID).Pluck("source_id", &ids).Error
	done := map[uuid.UUID]bool{}
	for _, id := range ids {
		done[id] = true
	}
	return done, err
}

// SaveScriptIndexStep commits one whole source, or atomically publishes the
// version after the authoritative manifest has been exhausted.
func SaveScriptIndexStep(tx *gorm.DB, r ScriptIndexRequest, chunks []ScriptChunk, finish bool) error {
	pending, err := pendingScriptIndex(tx, r.ProjectID)
	if err != nil || pending.AdoptedVersionID != r.VersionID {
		return err
	}
	if finish && pending.Missing {
		return errors.New("cannot publish incomplete script evidence index")
	}
	row := scriptEvidenceIndexRow{ProjectID: r.ProjectID, VersionID: r.VersionID}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error; err != nil {
		return err
	}
	if !finish {
		if len(chunks) == 0 {
			return nil
		}
		if pending.Ready {
			// Keep repaired sources invisible until the whole manifest is ready.
			if err := tx.Model(&scriptEvidenceIndexRow{}).Where("project_id=? AND version_id=?", r.ProjectID, r.VersionID).Update("ready", false).Error; err != nil {
				return err
			}
		}
		return tx.Table("workspace.script_evidence_chunk").Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(chunks, 128).Error
	}
	if err := tx.Model(&scriptEvidenceIndexRow{}).Where("project_id=? AND version_id=?", r.ProjectID, r.VersionID).Update("ready", true).Error; err != nil {
		return err
	}
	return tx.Where("project_id = ? AND version_id <> ?", r.ProjectID, r.VersionID).Delete(&scriptEvidenceIndexRow{}).Error
}

// PendingAnalysis locates older indexed books that predate episode checkpoints.
func PendingAnalysis(tx *gorm.DB, project uuid.UUID) (uuid.UUID, error) {
	var row struct{ AdoptedVersionID uuid.UUID }
	err := tx.Table("script.project_state s").Select("s.adopted_version_id").
		Joins("JOIN workspace.script_evidence_index i ON i.project_id=s.project_id AND i.version_id=s.adopted_version_id AND i.ready").
		Where("s.project_id=?", project).
		Where("(SELECT count(*) FROM script.episode_analysis a WHERE a.project_id=s.project_id AND a.version_id=s.adopted_version_id) < (SELECT jsonb_array_length(c.episodes) FROM script.split_confirmation c WHERE c.project_id=s.project_id AND c.version_id=s.adopted_version_id ORDER BY c.revision DESC LIMIT 1)").
		Scan(&row).Error
	return row.AdoptedVersionID, err
}
