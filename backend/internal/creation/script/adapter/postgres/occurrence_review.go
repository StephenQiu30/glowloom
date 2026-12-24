package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// DecideScene serializes against structure and adoption edits. The actor can
// recover the original receipt without reviving it or reading superseded text.
func (s *SourceStore) DecideScene(ctx context.Context, actor app.Actor, project uuid.UUID, c app.ReviewCommand) (app.ReviewReceipt, error) {
	var out app.ReviewReceipt
	if c.Key == uuid.Nil || c.StructureID == uuid.Nil || c.SceneKey == uuid.Nil || len(c.ExpectedRevision) != 64 {
		return out, domain.ErrInvalidStructure
	}
	data, err := json.Marshal(c)
	if err != nil {
		return out, err
	}
	hash := domain.ContentSHA(data)
	err = s.transaction(ctx, actor, project, true, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		if err := registerCommand(tx, actor, project, c.Key, "review_scene", hash, time.Now().UTC()); err != nil {
			return err
		}
		head, e := readState(tx, actor.OrgID, project, true)
		if e != nil {
			return e
		}
		var old struct {
			app.ReviewReceipt `gorm:"embedded"`
			RequestHash       string
		}
		lookup := tx.Table("script.scene_review").Where("org_id=? AND project_id=? AND actor_id=? AND request_key=?", actor.OrgID, project, actor.ID, c.Key).Limit(1).Scan(&old)
		if lookup.Error != nil {
			return lookup.Error
		}
		if lookup.RowsAffected != 0 {
			if old.RequestHash != hash {
				return app.ErrIdempotencyConflict
			}
			out = old.ReviewReceipt
			return nil
		}
		b, e := reviewBook(tx, actor.OrgID, project, head.AdoptedVersionID)
		if e != nil {
			return e
		}
		if b.Revision != c.ExpectedRevision {
			return app.ErrConflict
		}
		_, scene, e := b.Locate(c.StructureID, c.SceneKey)
		if e != nil {
			return app.ErrConflict
		}
		if e = b.Index.ValidateSceneDecision(scene, c.Decision); e != nil {
			return e
		}
		out, e = insertSceneReview(tx, actor, project, b.VersionID, c, hash, b.Index.ReviewContext(scene, c.Decision))
		return e
	})
	if err != nil {
		return app.ReviewReceipt{}, err
	}
	out.CreatedAt = out.CreatedAt.UTC()
	return out, nil
}

type sceneReviewRow struct {
	OrgID       uuid.UUID        `gorm:"column:org_id"`
	ProjectID   uuid.UUID        `gorm:"column:project_id"`
	VersionID   uuid.UUID        `gorm:"column:version_id"`
	StructureID uuid.UUID        `gorm:"column:structure_id"`
	SceneKey    uuid.UUID        `gorm:"column:scene_key"`
	ActorID     uuid.UUID        `gorm:"column:actor_id"`
	RequestKey  uuid.UUID        `gorm:"column:request_key"`
	RequestHash string           `gorm:"column:request_hash"`
	Parser      string           `gorm:"column:parser"`
	ContextHash string           `gorm:"column:context_hash"`
	Status      string           `gorm:"column:status"`
	Reason      string           `gorm:"column:reason"`
	EmptyScene  bool             `gorm:"column:empty_scene"`
	Reviewed    platformdb.JSONB `gorm:"column:reviewed"`
	Revision    int64            `gorm:"column:revision;<-:false"`
	CreatedAt   time.Time        `gorm:"column:created_at;<-:false"`
}

func (sceneReviewRow) TableName() string { return "script.scene_review" }

type sceneOccurrenceRow struct {
	ReviewRevision int64            `gorm:"column:review_revision"`
	Ordinal        int              `gorm:"column:ordinal"`
	Kind           string           `gorm:"column:kind"`
	SubjectID      uuid.UUID        `gorm:"column:subject_id"`
	Relation       string           `gorm:"column:relation"`
	ObjectID       *uuid.UUID       `gorm:"column:object_id"`
	Polarity       string           `gorm:"column:polarity"`
	Narrative      string           `gorm:"column:narrative"`
	Rejected       bool             `gorm:"column:rejected"`
	Quotes         platformdb.JSONB `gorm:"column:quotes"`
}

func (sceneOccurrenceRow) TableName() string { return "script.scene_occurrence" }

func insertSceneReview(tx *gorm.DB, actor app.Actor, project, version uuid.UUID, c app.ReviewCommand, hash, contextHash string) (app.ReviewReceipt, error) {
	var out app.ReviewReceipt
	d := c.Decision
	checked, err := json.Marshal(d.Reviewed)
	if err != nil {
		return out, err
	}
	review := sceneReviewRow{
		OrgID:       actor.OrgID,
		ProjectID:   project,
		VersionID:   version,
		StructureID: c.StructureID,
		SceneKey:    c.SceneKey,
		ActorID:     actor.ID,
		RequestKey:  c.Key,
		RequestHash: hash,
		Parser:      domain.ReviewParser,
		ContextHash: contextHash,
		Status:      d.Status,
		Reason:      d.Reason,
		EmptyScene:  d.EmptyScene,
		Reviewed:    platformdb.JSONB(checked),
	}
	err = tx.Clauses(clause.Returning{Columns: []clause.Column{
		{Name: "structure_id"}, {Name: "scene_key"}, {Name: "revision"}, {Name: "actor_id"}, {Name: "created_at"},
	}}).Create(&review).Error
	if err != nil {
		return out, err
	}
	out = app.ReviewReceipt{
		StructureID: review.StructureID,
		SceneKey:    review.SceneKey,
		Revision:    review.Revision,
		ActorID:     review.ActorID,
		CreatedAt:   review.CreatedAt,
	}
	if len(d.Facts) > 0 {
		rows := make([]sceneOccurrenceRow, 0, len(d.Facts))
		for i, fact := range d.Facts {
			quotes, marshalErr := json.Marshal(fact.Quotes)
			if marshalErr != nil {
				return out, marshalErr
			}
			rows = append(rows, sceneOccurrenceRow{
				ReviewRevision: out.Revision,
				Ordinal:        i + 1,
				Kind:           fact.Kind,
				SubjectID:      fact.SubjectID,
				Relation:       fact.Relation,
				ObjectID:       fact.ObjectID,
				Polarity:       fact.Polarity,
				Narrative:      fact.Narrative,
				Rejected:       fact.Rejected,
				Quotes:         platformdb.JSONB(quotes),
			})
		}
		err = tx.Create(&rows).Error
	}
	return out, err
}
