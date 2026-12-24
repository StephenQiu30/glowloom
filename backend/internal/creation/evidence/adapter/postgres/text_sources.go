package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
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

// TextAsset is the Media revision accepted by Evidence for a candidate.
type TextAsset struct {
	Revision          int64
	Title, Hash, Body string
}

// ProjectTextLibrary provides Media facts in the Evidence transaction.
type ProjectTextLibrary interface {
	VisibleTextIDs(ctx context.Context, org, project uuid.UUID) *gorm.DB
	LockText(ctx context.Context, org, project, id uuid.UUID, withBody bool) (TextAsset, bool, error)
}

// TextSources persists Evidence candidates and receipts.
type TextSources struct {
	tx      *gorm.DB
	library ProjectTextLibrary
}

// NewTextSources binds the supplied Media port to the caller's transaction.
func NewTextSources(tx *gorm.DB, library ProjectTextLibrary) *TextSources {
	return &TextSources{tx: tx, library: library}
}

func (s *TextSources) lockTextAsset(ctx context.Context, org, project, id uuid.UUID, withBody bool) (TextAsset, error) {
	asset, found, err := s.library.LockText(ctx, org, project, id, withBody)
	if err == nil && !found {
		return asset, evidence.ErrSourceMissing
	}
	return asset, err
}

const textStatusColumns = `s.id,s.id AS asset_id,s.revision,s.candidate_version_id,s.published_version_id,v.asset_revision,v.title,
	CASE WHEN s.withdrawn THEN 'withdrawn' WHEN s.published_version_id=v.id THEN 'published'
	 WHEN v.status IN ('queued','indexing') AND t.failed THEN 'failed' WHEN v.status='queued' AND t.leased THEN 'indexing' ELSE v.status END AS status,
	CASE WHEN s.withdrawn THEN '' WHEN v.status IN ('queued','indexing') AND t.failed THEN 'temporarily_unavailable' ELSE v.failure END AS failure`

func (s *TextSources) textProjection(ctx context.Context, org, project uuid.UUID) *gorm.DB {
	return s.tx.WithContext(ctx).Table("workspace.project_text_source AS s").Select(textStatusColumns).
		Joins("JOIN workspace.project_text_version v ON v.id = s.candidate_version_id AND v.source_id = s.id").
		Joins("JOIN (?) AS visible ON visible.id = s.id", s.library.VisibleTextIDs(ctx, org, project)).
		Joins("LEFT JOIN (?) AS t ON t.business_id = v.id::text || '/' || v.attempt::text", taskruntime.WorkStateProjection(ctx, s.tx, TextIndexTask)).
		Where("s.project_id = ?", project)
}

// ListTextSources lists currently readable project-library sources.
func (s *TextSources) ListTextSources(ctx context.Context, org, project uuid.UUID, f evidence.TextFilter) (evidence.TextPage, error) {
	page := evidence.TextPage{Items: []evidence.TextSource{}}
	if f.Limit == 0 {
		f.Limit = 20
	}
	if f.Limit < 1 || f.Limit > 100 || !slices.Contains([]string{"", "queued", "indexing", "ready", "published", "failed", "withdrawn"}, f.Status) {
		return page, evidence.ErrInvalid
	}
	q := s.tx.WithContext(ctx).Table("(?) AS entries", s.textProjection(ctx, org, project))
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

func (s *TextSources) lockTextSource(ctx context.Context, org, project, id uuid.UUID) (evidence.TextSource, error) {
	var src evidence.TextSource
	err := s.textProjection(ctx, org, project).Where("s.id = ?", id).
		Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate, Table: clause.Table{Name: "s"}}).Take(&src).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return src, evidence.ErrSourceMissing
	}
	return src, err
}

// RegisterTextSource registers the current authorized library revision and queues its parser atomically.
func (s *TextSources) RegisterTextSource(ctx context.Context, org, project, actor, key uuid.UUID, in evidence.RegisterText) (evidence.TextSource, error) {
	if in.AssetID == uuid.Nil || in.AssetRevision < 1 {
		return evidence.TextSource{}, evidence.ErrInvalid
	}
	return s.textCommand(ctx, org, project, actor, key, in.AssetID, "register", in, func(tx *gorm.DB, asset TextAsset) error {
		if in.AssetRevision != asset.Revision {
			return evidence.ErrSourceConflict
		}
		if err := tx.Table("workspace.project_text_source").Clauses(clause.OnConflict{DoNothing: true}).
			Create(map[string]any{"id": in.AssetID, "project_id": project}).Error; err != nil {
			return err
		}
		var head struct {
			ProjectID uuid.UUID
			Revision  int64
			VersionID *uuid.UUID
			Withdrawn bool
		}
		if err := tx.Table("workspace.project_text_source AS s").
			Select("s.project_id, s.withdrawn, s.candidate_version_id AS version_id, v.asset_revision AS revision").
			Joins("LEFT JOIN workspace.project_text_version v ON v.id = s.candidate_version_id").
			Where("s.id = ?", in.AssetID).
			Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate, Table: clause.Table{Name: "s"}}).Find(&head).Error; err != nil {
			return err
		}
		if head.ProjectID != project {
			return evidence.ErrSourceMissing
		}
		if !head.Withdrawn && head.VersionID != nil && head.Revision == in.AssetRevision {
			return nil
		}
		job := TextIndexRequest{OrgID: org, ProjectID: project, ActorID: actor, SourceID: in.AssetID, VersionID: uuid.New(), Attempt: 1}
		if err := tx.Table("workspace.project_text_version").Create(map[string]any{
			"id": job.VersionID, "source_id": in.AssetID, "asset_revision": asset.Revision,
			"content_hash": asset.Hash, "title": asset.Title, "requested_by": actor,
		}).Error; err != nil {
			return err
		}
		if err := tx.Table("workspace.project_text_source").Where("id = ?", in.AssetID).Updates(map[string]any{
			"revision":             gorm.Expr("CASE WHEN candidate_version_id IS NULL THEN revision ELSE revision + 1 END"),
			"candidate_version_id": job.VersionID, "withdrawn": false,
		}).Error; err != nil {
			return err
		}
		return scheduleTextIndex(tx, job)
	})
}

// ChangeTextSource applies the authorized, revision-checked lifecycle command.
func (s *TextSources) ChangeTextSource(ctx context.Context, org, project, actor, key, id uuid.UUID, action string, in evidence.TextTransition) (evidence.TextSource, error) {
	if in.ExpectedRevision <= 0 || !slices.Contains([]string{"retry", "publish", "withdraw"}, action) || (in.VersionID == uuid.Nil) != (action == "withdraw") {
		return evidence.TextSource{}, evidence.ErrInvalid
	}
	return s.textCommand(ctx, org, project, actor, key, id, action, in, func(tx *gorm.DB, asset TextAsset) error {
		src, err := s.lockTextSource(ctx, org, project, id)
		if err != nil {
			return err
		}
		if src.Revision != in.ExpectedRevision || src.Status == "withdrawn" {
			return evidence.ErrSourceConflict
		}
		if action == "withdraw" {
			return tx.Table("workspace.project_text_source").Where("id = ?", id).
				Updates(map[string]any{"withdrawn": true, "published_version_id": nil, "revision": gorm.Expr("revision + 1")}).Error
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
			return tx.Table("workspace.project_text_source").Where("id = ?", id).
				Updates(map[string]any{"published_version_id": in.VersionID, "revision": gorm.Expr("revision + 1")}).Error
		}
		if src.Status == "queued" || src.Status == "indexing" {
			return nil
		}
		if src.Status != "failed" || (src.Failure != "temporarily_unavailable" && src.Failure != "access_revoked") {
			return evidence.ErrSourceConflict
		}
		var version struct{ Attempt int }
		updated := tx.Model(&version).Table("workspace.project_text_version").
			Where("id = ?", in.VersionID).
			Clauses(clause.Returning{Columns: []clause.Column{{Name: "attempt"}}}).
			Updates(map[string]any{
				"attempt": gorm.Expr("attempt + 1"), "requested_by": actor, "status": "queued", "failure": "",
			})
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return evidence.ErrSourceConflict
		}
		job := TextIndexRequest{OrgID: org, ProjectID: project, ActorID: actor, SourceID: id, VersionID: in.VersionID, Attempt: version.Attempt}
		if err := tx.Table("workspace.project_text_source").Where("id = ?", id).
			Update("revision", gorm.Expr("revision + 1")).Error; err != nil {
			return err
		}
		return scheduleTextIndex(tx, job)
	})
}

func scheduleTextIndex(tx *gorm.DB, job TextIndexRequest) error {
	return taskruntime.EnqueueReference(tx.Statement.Context, tx, TextIndexTask, job.BusinessID(), time.Now(), job)
}

// textCommand records only the metadata response. Live access is always checked before a replay.
func (s *TextSources) textCommand(ctx context.Context, org, project, actor, key, id uuid.UUID, action string, input any, apply func(*gorm.DB, TextAsset) error) (evidence.TextSource, error) {
	var src evidence.TextSource
	if org == uuid.Nil || project == uuid.Nil || actor == uuid.Nil || key == uuid.Nil || id == uuid.Nil {
		return src, evidence.ErrInvalid
	}
	asset, err := s.lockTextAsset(ctx, org, project, id, false)
	if err != nil {
		return src, err
	}
	raw, err := json.Marshal([]any{action, id, input})
	if err != nil {
		return src, err
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	// Serialize the command key before its receipt exists.
	tx := s.tx.WithContext(ctx)
	if err := advisoryLockProjectText(tx, "project-text/"+project.String()+"/"+actor.String()+"/"+key.String()); err != nil {
		return src, err
	}
	var receipt struct {
		RequestHash string
		Response    platformdb.JSONB
	}
	replay := tx.Table("workspace.project_text_command").Select("request_hash", "response").
		Where("project_id = ? AND actor_id = ? AND request_key = ?", project, actor, key).Find(&receipt)
	if replay.Error != nil {
		return src, replay.Error
	}
	if replay.RowsAffected > 0 {
		if receipt.RequestHash != digest {
			return src, evidence.ErrSourceConflict
		}
		err := json.Unmarshal(receipt.Response, &src)
		return src, err
	}
	if err := apply(tx, asset); err != nil {
		return src, err
	}
	src, err = s.lockTextSource(ctx, org, project, id)
	if err != nil {
		return src, err
	}
	response, err := json.Marshal(src)
	if err != nil {
		return src, err
	}
	return src, tx.Table("workspace.project_text_command").Create(map[string]any{
		"project_id": project, "actor_id": actor, "request_key": key, "request_hash": digest,
		"response": platformdb.JSONB(response),
	}).Error
}

// advisoryLockProjectText acquires a PostgreSQL transaction-scoped advisory lock, which GORM has no query builder for.
func advisoryLockProjectText(tx *gorm.DB, key string) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", key).Error
}
