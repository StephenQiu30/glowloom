package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// EpisodePlanRecord contains the durable author-approved episode snapshot.
type EpisodePlanRecord struct {
	Revision    int64
	StructureID *uuid.UUID
	Continuity  string
	Definitions json.RawMessage
	Scenes      json.RawMessage
}

// ReadEpisodePlan returns a zero revision when no plan has been adopted.
// With lock enabled, the caller holds the existing plan through its dependent write.
func ReadEpisodePlan(ctx context.Context, tx *gorm.DB, episodeID uuid.UUID, lock bool) (EpisodePlanRecord, error) {
	query := tx.WithContext(ctx).Table("agent_business.episode_production").
		Select("revision, structure_id, continuity, definitions, scenes").Where("episode_id = ?", episodeID)
	if lock {
		query = query.Clauses(clause.Locking{Strength: "SHARE"})
	}
	var plan EpisodePlanRecord
	err := query.Row().Scan(&plan.Revision, &plan.StructureID, &plan.Continuity, &plan.Definitions, &plan.Scenes)
	if errors.Is(err, sql.ErrNoRows) {
		return EpisodePlanRecord{}, nil
	}
	return plan, err
}

type episodeProductionRow struct {
	EpisodeID   uuid.UUID        `gorm:"column:episode_id"`
	Revision    int64            `gorm:"column:revision"`
	StructureID *uuid.UUID       `gorm:"column:structure_id"`
	Continuity  string           `gorm:"column:continuity"`
	Definitions platformdb.JSONB `gorm:"column:definitions"`
	Scenes      platformdb.JSONB `gorm:"column:scenes"`
}

func (episodeProductionRow) TableName() string {
	return "agent_business.episode_production"
}

// SaveEpisodePlan creates or advances the approved plan at the caller's expected revision.
func SaveEpisodePlan(ctx context.Context, tx *gorm.DB, episodeID uuid.UUID, plan EpisodePlanRecord) error {
	db := tx.WithContext(ctx)
	var write *gorm.DB
	if plan.Revision == 0 {
		row := episodeProductionRow{
			EpisodeID:   episodeID,
			Revision:    1,
			StructureID: plan.StructureID,
			Continuity:  plan.Continuity,
			Definitions: platformdb.JSONB(plan.Definitions),
			Scenes:      platformdb.JSONB(plan.Scenes),
		}
		write = db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
	} else {
		write = db.Model(&episodeProductionRow{}).
			Where("episode_id = ? AND revision = ?", episodeID, plan.Revision).
			Updates(map[string]any{
				"revision":     gorm.Expr("revision + 1"),
				"structure_id": plan.StructureID,
				"continuity":   plan.Continuity,
				"definitions":  platformdb.JSONB(plan.Definitions),
				"scenes":       platformdb.JSONB(plan.Scenes),
			})
	}
	if write.Error != nil {
		return write.Error
	}
	if write.RowsAffected != 1 {
		return domain.ErrConflict
	}
	return nil
}

// DraftDeliveryRecord identifies the session and Run that wrote a canvas draft.
type DraftDeliveryRecord struct {
	SessionID, RunID uuid.UUID
	Result           []byte
}

// ReadEpisodeDraftDeliveries reads the authored deliveries for a pinned episode plan.
func ReadEpisodeDraftDeliveries(ctx context.Context, db *gorm.DB, scope domain.Scope, canvasID, episodeID uuid.UUID, continuity string) ([]DraftDeliveryRecord, error) {
	scope.CanvasID = &canvasID
	authorized, err := json.Marshal(scope)
	if err != nil {
		return nil, err
	}
	var rows []DraftDeliveryRecord
	err = db.WithContext(ctx).
		Table("agent_business.call_receipt AS r").
		Select("a.session_id, r.root_run_id AS run_id, r.result").
		Joins("JOIN agent_business.run_authorization a USING (root_run_id)").
		Where("r.name = 'canvas_append_drafts' AND r.status = 'completed' AND r.result->>'status' = 'written'").
		Where("r.result->>'canvas_id' = ? AND r.result->'source'->>'episode_id' = ? AND r.result->'source'->>'continuity' = ?",
			canvasID.String(), episodeID.String(), continuity).
		Where(`r.result->'nodes' @> '[{"kind":"shot"}]'::jsonb AND a.scope @> ?::jsonb`, string(authorized)).
		Order("r.created_at, r.receipt_id").
		Scan(&rows).Error
	return rows, err
}

// ReadSceneDraftReceipt finds the latest completed storyboard delivery within the Run.
func ReadSceneDraftReceipt(ctx context.Context, db *gorm.DB, runID, canvasID, commandID uuid.UUID) ([]byte, error) {
	var raw []byte
	query := db.WithContext(ctx).Table("agent_business.call_receipt").Select("result").
		Where("root_run_id = ? AND name = 'canvas_append_drafts' AND status = 'completed'", runID).
		Where("result->>'canvas_id' = ? AND result->>'status' IN ('written','reused')", canvasID.String()).
		Where(`(result->'source'->>'version_id' IS NOT NULL OR result->>'brief_id' IS NOT NULL) AND result->'nodes' @> '[{"kind":"shot"}]'::jsonb`)
	if commandID != uuid.Nil {
		query = query.Where("result->>'command_id' = ?", commandID.String())
	}
	err := query.Order("created_at DESC, receipt_id DESC").Limit(1).Row().Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, domain.ErrNotFound
	}
	return raw, err
}

// ReadAssetDraftReceipt requires a real candidate issued to this run.
// Keep staging receipts and editable Canvas deliveries disjoint.
func ReadAssetDraftReceipt(ctx context.Context, db *gorm.DB, run, canvas, node uuid.UUID) ([]byte, error) {
	var raw []byte
	err := db.WithContext(ctx).Table("agent_business.call_receipt").Select("result").
		Where("root_run_id = ? AND status = 'completed' AND result->>'canvas_id' = ?", run, canvas.String()).
		Where(`(name = 'canvas_append_drafts' AND result->>'status' IN ('written','reused') AND
   result->'nodes' @> jsonb_build_array(jsonb_build_object('node_id',?::text))) OR
   (name = 'script_stage_assets' AND result->>'status' = 'staged' AND
   result->'candidates' @> jsonb_build_array(jsonb_build_object('candidate_id',?::text)))`, node.String(), node.String()).
		Order("created_at DESC, receipt_id DESC").Limit(1).Row().Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, domain.ErrNotFound
	}
	return raw, err
}

// ReadOriginalDraftReceipt reads the immutable delivery for a previously accepted Canvas command.
func ReadOriginalDraftReceipt(ctx context.Context, tx *gorm.DB, canvasID, commandID uuid.UUID) ([]byte, error) {
	var body []byte
	err := tx.WithContext(ctx).Table("agent_business.call_receipt").Select("result").
		Where("name = 'canvas_append_drafts' AND result->>'command_id' = ? AND result->>'canvas_id' = ? AND result->>'status' = 'written'", commandID.String(), canvasID.String()).
		Limit(1).Row().Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return body, err
}
