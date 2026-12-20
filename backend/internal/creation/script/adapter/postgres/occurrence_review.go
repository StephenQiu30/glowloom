package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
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

func insertSceneReview(tx *gorm.DB, actor app.Actor, project, version uuid.UUID, c app.ReviewCommand, hash, contextHash string) (app.ReviewReceipt, error) {
	var out app.ReviewReceipt
	d := c.Decision
	checked, err := json.Marshal(d.Reviewed)
	if err != nil {
		return out, err
	}
	err = tx.Raw(`INSERT INTO script.scene_review
 (org_id,project_id,version_id,structure_id,scene_key,actor_id,request_key,request_hash,parser,context_hash,status,reason,empty_scene,reviewed)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb)
 RETURNING structure_id,scene_key,revision,actor_id,created_at`, actor.OrgID, project, version, c.StructureID, c.SceneKey, actor.ID, c.Key, hash, domain.ReviewParser, contextHash, d.Status, d.Reason, d.EmptyScene, string(checked)).Scan(&out).Error
	if err != nil {
		return out, err
	}
	if len(d.Facts) > 0 {
		data, marshalErr := json.Marshal(d.Facts)
		if marshalErr != nil {
			return out, marshalErr
		}
		err = tx.Exec(`INSERT INTO script.scene_occurrence
 (review_revision,ordinal,kind,subject_id,relation,object_id,polarity,narrative,rejected,quotes)
 SELECT ?,n,entry->>'kind',(entry->>'subject_id')::uuid,entry->>'relation',(entry->>'object_id')::uuid,
 entry->>'polarity',entry->>'narrative',(entry->>'rejected')::boolean,entry->'quotes'
 FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY AS v(entry,n)`, out.Revision, string(data)).Error
	}
	return out, err
}
