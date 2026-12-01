package postgres

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// TextIndexTask is the local, lexical-only indexing job for a registered project text.
const TextIndexTask = "project.text_index"

// TextIndexRequest binds one attempt to the actor who authorized it.
type TextIndexRequest struct {
	OrgID     uuid.UUID `json:"org_id"`
	ProjectID uuid.UUID `json:"project_id"`
	ActorID   uuid.UUID `json:"actor_id"`
	SourceID  uuid.UUID `json:"source_id"`
	VersionID uuid.UUID `json:"version_id"`
	Attempt   int       `json:"attempt"`
}

// BusinessID allows retries to coexist with older completed or parked tasks.
func (r TextIndexRequest) BusinessID() string {
	return fmt.Sprintf("%s/%d", r.VersionID, r.Attempt)
}

type textAsset struct {
	Revision int64
	Title    string
	Hash     string
}

func lockTextAsset(tx *gorm.DB, org, project, id uuid.UUID) (textAsset, error) {
	var a textAsset
	r := tx.Raw(`SELECT i.revision,i.title,encode(sha256(convert_to(i.plain_text,'UTF8')),'hex') AS hash
		FROM media.library_item i JOIN media.library l ON l.id=i.library_id
		WHERE l.org_id=? AND l.project_id=? AND l.kind='project' AND i.id=?
		  AND i.catalog_state='active' AND i.plain_text IS NOT NULL AND i.purged_at IS NULL FOR SHARE OF i`, org, project, id).Scan(&a)
	if r.Error == nil && r.RowsAffected == 0 {
		return a, evidence.ErrSourceMissing
	}
	return a, r.Error
}

const textProjection = `SELECT s.id,s.id AS asset_id,s.revision,s.candidate_version_id,s.published_version_id,v.asset_revision,v.title,
	CASE WHEN s.withdrawn THEN 'withdrawn' WHEN s.published_version_id=v.id THEN 'published'
	 WHEN v.status IN ('queued','indexing') AND t.failed_at IS NOT NULL THEN 'failed' WHEN v.status='queued' AND t.lease_until>statement_timestamp() THEN 'indexing' ELSE v.status END AS status,
	CASE WHEN s.withdrawn THEN '' WHEN v.status IN ('queued','indexing') AND t.failed_at IS NOT NULL THEN 'temporarily_unavailable' ELSE v.failure END AS failure
	FROM workspace.project_text_source s JOIN workspace.project_text_version v ON v.id=s.candidate_version_id AND v.source_id=s.id
	JOIN media.library_item i ON i.id=s.id AND i.catalog_state='active' AND i.plain_text IS NOT NULL AND i.purged_at IS NULL
	JOIN media.library l ON l.id=i.library_id AND l.kind='project' AND l.project_id=s.project_id
	LEFT JOIN infra.task_work t ON t.service_owner=infra.runtime_owner() AND t.kind='project.text_index' AND t.business_id=v.id::text||'/'||v.attempt::text
	WHERE l.org_id=? AND s.project_id=?`

// ListTextSources lists currently readable project-library sources.
func ListTextSources(tx *gorm.DB, org, project uuid.UUID, f evidence.TextFilter) (evidence.TextPage, error) {
	page := evidence.TextPage{Items: []evidence.TextSource{}}
	if f.Limit == 0 {
		f.Limit = 20
	}
	if f.Limit < 1 || f.Limit > 100 || !slices.Contains([]string{"", "queued", "indexing", "ready", "published", "failed", "withdrawn"}, f.Status) {
		return page, evidence.ErrInvalid
	}
	q := tx.Table("(?) AS entries", tx.Raw(textProjection, org, project))
	if f.After != uuid.Nil {
		q = q.Where("id>?", f.After)
	}
	if f.Status != "" {
		q = q.Where("status=?", f.Status)
	}
	if err := q.Order("id").Limit(f.Limit + 1).Find(&page.Items).Error; err != nil {
		return page, err
	}
	if len(page.Items) > f.Limit {
		page.Items = page.Items[:f.Limit]
		page.Next = &page.Items[f.Limit-1].ID
	}
	return page, nil
}

func textSource(tx *gorm.DB, org, project, id uuid.UUID) (evidence.TextSource, error) {
	var src evidence.TextSource
	row := tx.Raw(textProjection+" AND s.id=? FOR UPDATE OF s", org, project, id).Scan(&src)
	if row.Error == nil && row.RowsAffected == 0 {
		return src, evidence.ErrSourceMissing
	}
	return src, row.Error
}

// RegisterTextSource registers the current authorized library revision and queues its parser atomically.
func RegisterTextSource(tx *gorm.DB, org, project, actor, key uuid.UUID, in evidence.RegisterText) (evidence.TextSource, error) {
	if in.AssetID == uuid.Nil || in.AssetRevision < 1 {
		return evidence.TextSource{}, evidence.ErrInvalid
	}
	return textCommand(tx, org, project, actor, key, in.AssetID, "register", in, func(asset textAsset) error {
		if in.AssetRevision != asset.Revision {
			return evidence.ErrSourceConflict
		}
		if err := tx.Exec("INSERT INTO workspace.project_text_source(id,project_id) VALUES(?,?) ON CONFLICT DO NOTHING", in.AssetID, project).Error; err != nil {
			return err
		}
		var head struct {
			ProjectID uuid.UUID
			Revision  int64
			VersionID *uuid.UUID
			Withdrawn bool
		}
		if err := tx.Raw(`SELECT s.project_id,s.withdrawn,s.candidate_version_id AS version_id,v.asset_revision AS revision
			FROM workspace.project_text_source s LEFT JOIN workspace.project_text_version v ON v.id=s.candidate_version_id
			WHERE s.id=? FOR UPDATE OF s`, in.AssetID).Scan(&head).Error; err != nil {
			return err
		}
		if head.ProjectID != project {
			return evidence.ErrSourceMissing
		}
		if !head.Withdrawn && head.VersionID != nil && head.Revision == in.AssetRevision {
			return nil
		}
		job := TextIndexRequest{OrgID: org, ProjectID: project, ActorID: actor, SourceID: in.AssetID, VersionID: uuid.New(), Attempt: 1}
		if err := tx.Exec(`INSERT INTO workspace.project_text_version(id,source_id,asset_revision,content_hash,title,requested_by)
			VALUES(?,?,?,?,?,?)`, job.VersionID, in.AssetID, asset.Revision, asset.Hash, asset.Title, actor).Error; err != nil {
			return err
		}
		if err := tx.Exec(`UPDATE workspace.project_text_source SET revision=CASE WHEN candidate_version_id IS NULL THEN revision ELSE revision+1 END,
			candidate_version_id=?,withdrawn=false WHERE id=?`, job.VersionID, in.AssetID).Error; err != nil {
			return err
		}
		return scheduleTextIndex(tx, job)
	})
}

// ChangeTextSource applies the authorized, revision-checked lifecycle command.
func ChangeTextSource(tx *gorm.DB, org, project, actor, key, id uuid.UUID, action string, in evidence.TextTransition) (evidence.TextSource, error) {
	if in.ExpectedRevision <= 0 || !slices.Contains([]string{"retry", "publish", "withdraw"}, action) || (in.VersionID == uuid.Nil) != (action == "withdraw") {
		return evidence.TextSource{}, evidence.ErrInvalid
	}
	return textCommand(tx, org, project, actor, key, id, action, in, func(asset textAsset) error {
		src, err := textSource(tx, org, project, id)
		if err != nil {
			return err
		}
		if src.Revision != in.ExpectedRevision || src.Status == "withdrawn" {
			return evidence.ErrSourceConflict
		}
		if action == "withdraw" {
			return tx.Exec(`UPDATE workspace.project_text_source SET withdrawn=true,published_version_id=NULL,revision=revision+1 WHERE id=?`, id).Error
		}
		if src.CandidateVersionID != in.VersionID || src.AssetRevision != asset.Revision {
			return evidence.ErrSourceConflict
		}
		if action == "publish" {
			if src.Status == "published" {
				return nil
			}
			if src.Status != "ready" {
				return evidence.ErrSourceConflict
			}
			return tx.Exec(`UPDATE workspace.project_text_source SET published_version_id=?,revision=revision+1 WHERE id=?`, in.VersionID, id).Error
		}
		if src.Status == "queued" || src.Status == "indexing" {
			return nil
		}
		if src.Status != "failed" || (src.Failure != "temporarily_unavailable" && src.Failure != "access_revoked") {
			return evidence.ErrSourceConflict
		}
		job := TextIndexRequest{OrgID: org, ProjectID: project, ActorID: actor, SourceID: id, VersionID: in.VersionID}
		if err := tx.Raw(`UPDATE workspace.project_text_version SET attempt=attempt+1,requested_by=?,status='queued',failure='' WHERE id=? RETURNING attempt`, actor, in.VersionID).Scan(&job.Attempt).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE workspace.project_text_source SET revision=revision+1 WHERE id=?", id).Error; err != nil {
			return err
		}
		return scheduleTextIndex(tx, job)
	})
}

func scheduleTextIndex(tx *gorm.DB, job TextIndexRequest) error {
	return taskruntime.EnqueueReference(tx.Statement.Context, tx, TextIndexTask, job.BusinessID(), time.Now(), job)
}

// textCommand records only the metadata response. Live access is always checked before a replay.
func textCommand(tx *gorm.DB, org, project, actor, key, id uuid.UUID, action string, input any, apply func(textAsset) error) (evidence.TextSource, error) {
	var src evidence.TextSource
	if org == uuid.Nil || project == uuid.Nil || actor == uuid.Nil || key == uuid.Nil || id == uuid.Nil {
		return src, evidence.ErrInvalid
	}
	asset, err := lockTextAsset(tx, org, project, id)
	if err != nil {
		return src, err
	}
	raw, err := json.Marshal([]any{action, id, input})
	if err != nil {
		return src, err
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "project-text/"+project.String()+"/"+actor.String()+"/"+key.String()).Error; err != nil {
		return src, err
	}
	var receipt struct{ RequestHash, Response string }
	replay := tx.Raw(`SELECT request_hash,response::text FROM workspace.project_text_command
		WHERE project_id=? AND actor_id=? AND request_key=?`, project, actor, key).Scan(&receipt)
	if replay.Error != nil {
		return src, replay.Error
	}
	if replay.RowsAffected > 0 {
		if receipt.RequestHash != digest {
			return src, evidence.ErrSourceConflict
		}
		err := json.Unmarshal([]byte(receipt.Response), &src)
		return src, err
	}
	if err := apply(asset); err != nil {
		return src, err
	}
	src, err = textSource(tx, org, project, id)
	if err != nil {
		return src, err
	}
	response, err := json.Marshal(src)
	if err != nil {
		return src, err
	}
	return src, tx.Exec(`INSERT INTO workspace.project_text_command(project_id,actor_id,request_key,request_hash,response)
		VALUES(?,?,?,?,?::jsonb)`, project, actor, key, digest, string(response)).Error
}
