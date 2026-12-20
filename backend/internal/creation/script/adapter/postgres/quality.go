package postgres

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
)

// ParsingQuality follows the immutable episode membership for this head, including
// inherited episodes. An older confirmed structure never hides a pending edit.
func (s *SourceStore) ParsingQuality(ctx context.Context, actor application.Actor, project uuid.UUID) (application.ParsingQuality, error) {
	out := application.ParsingQuality{ProjectID: project, FailureCounts: map[string]int64{}}
	err := s.transaction(ctx, actor, project, false, func(tx *gorm.DB, _ application.ProjectAccess, _ application.ProjectFacts) error {
		state, err := readState(tx, actor.OrgID, project, true)
		if err != nil {
			return err
		}
		out.Revision, out.VersionID = state.Revision, state.DraftVersionID
		if err := importFailures(tx, actor.OrgID, &out); err != nil {
			return err
		}
		if state.DraftVersionID == nil {
			return nil
		}
		episodes, err := readEpisodes(tx, actor.OrgID, project, *state.DraftVersionID, false)
		if err != nil {
			return err
		}
		ids := make([]uuid.UUID, 0, len(episodes))
		for _, ep := range episodes {
			if ep.CurrentStructureID == nil {
				out.Unprocessed++
				continue
			}
			if ep.ConfirmedStructureID != nil && *ep.CurrentStructureID == *ep.ConfirmedStructureID {
				out.Confirmed++
			} else {
				out.Candidates++
			}
			ids = append(ids, *ep.CurrentStructureID)
		}
		if len(ids) == 0 {
			return nil
		}
		var counts struct{ N, Unassigned, Scenes, Unbound int64 }
		err = tx.Raw(`WITH current_docs AS (
 SELECT id,CASE WHEN jsonb_typeof(document->'unassigned_lines')='array' THEN jsonb_array_length(document->'unassigned_lines') ELSE 0 END n
 FROM script.episode_structure WHERE org_id=? AND project_id=? AND id IN ?
 ), current_scenes AS (
 SELECT s.id FROM script.scene s JOIN current_docs d ON s.episode_structure_id=d.id
 WHERE s.org_id=? AND s.project_id=?
 )
 SELECT count(*) n, coalesce(sum(n),0) unassigned,
 (SELECT count(*) FROM current_scenes) scenes,
 (SELECT count(*) FROM script.dialogue_line l JOIN current_scenes c ON c.id=l.scene_id
 WHERE l.org_id=? AND l.project_id=? AND l.character_id IS NULL) unbound FROM current_docs`,
			actor.OrgID, project, ids, actor.OrgID, project, actor.OrgID, project).Scan(&counts).Error
		if err != nil {
			return fmt.Errorf("aggregate project structure: %w", err)
		}
		if counts.N != int64(len(ids)) {
			return application.ErrConflict
		}
		out.Scenes, out.UnassignedLines, out.UnboundSpeakers = counts.Scenes, counts.Unassigned, counts.Unbound
		return nil
	})
	if err != nil {
		return application.ParsingQuality{}, err
	}
	return out, nil
}

func importFailures(tx *gorm.DB, org uuid.UUID, out *application.ParsingQuality) error {
	// Use one aggregate per job, including jobs that failed before any file was processed.
	var rows []struct {
		Status, Code string
		Total        int64
	}
	err := tx.Raw(`SELECT s.status,coalesce(nullif(s.failure_code,''),f.code,'') code,count(*) total
 FROM script.import_job j JOIN script.import_state s ON s.job_id=j.id
 LEFT JOIN LATERAL (
 SELECT latest.result->>'failure_code' code FROM (
 SELECT DISTINCT ON (r.position) r.position,r.result
 FROM script.import_file_result r WHERE r.job_id=j.id AND r.attempt<=s.attempt
 ORDER BY r.position,r.attempt DESC
 ) latest WHERE latest.result->>'status'='failed' ORDER BY latest.position LIMIT 1
 ) f ON TRUE
 WHERE j.org_id=? AND j.project_id=? AND s.status IN ('partial','failed') GROUP BY 1,2`, org, out.ProjectID).Scan(&rows).Error
	if err != nil {
		return fmt.Errorf("aggregate project imports: %w", err)
	}
	for _, row := range rows {
		if row.Status == "partial" {
			out.PartialImports += row.Total
		} else {
			out.FailedImports += row.Total
		}
		switch row.Code {
		case "import_actor_forbidden", "script_revision_conflict", "import_object_mismatch", "import_object_unknown", "import_interrupted", "import_content_invalid", "source_extraction_failed":
			out.FailureCounts[row.Code] += row.Total
		default:
			out.FailureCounts["import_failed"] += row.Total
		}
	}
	return nil
}
