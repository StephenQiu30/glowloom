package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// FolderMediaFactory binds media eligibility locks to the directory transaction.
type FolderMediaFactory func(*gorm.DB) application.FolderMediaReader

// FolderStore owns personal classification and guarded whole-folder recycling.
type FolderStore struct {
	db     *gorm.DB
	work   ProjectWorkFactory
	media  FolderMediaFactory
	scopes RequestScopeFactory
}

// NewFolderStore explicitly injects current work and cover ownership evidence.
func NewFolderStore(db *gorm.DB, work ProjectWorkFactory, media FolderMediaFactory) *FolderStore {
	return &FolderStore{db: db, work: work, media: media}
}

// NewScopedFolderStore binds every directory operation to the current request authority.
func NewScopedFolderStore(db *gorm.DB, scopes RequestScopeFactory, work ProjectWorkFactory, media FolderMediaFactory) *FolderStore {
	return &FolderStore{db: db, scopes: scopes, work: work, media: media}
}

func (s *FolderStore) requireScope(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, write bool) error {
	return (&Store{scopes: s.scopes}).requireScope(ctx, tx, actor, write)
}

// LockProjectLibrary serializes one actor's assignments before taking project locks.
// Copy admission must take the same lock before its source project FOR UPDATE.
func LockProjectLibrary(ctx context.Context, tx *gorm.DB, actor identityapp.Principal) error {
	if tx == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil || actor.ScopeID == uuid.Nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if err := advisoryLockKeyed(tx.WithContext(ctx), 69370, actor.ScopeID.String()+":"+actor.ID.String()); err != nil {
		return fmt.Errorf("lock personal project library: %w", err)
	}
	return nil
}

type folderRow struct {
	ID, OrgID, ActorID           uuid.UUID
	Name                         string
	CoverProjectID, CoverAssetID *uuid.UUID
	Revision                     int64
	IsDelete                     bool
	DeleteTime                   *time.Time
	CreateTime, UpdateTime       time.Time
}

func (r folderRow) folder() (domain.ProjectFolder, error) {
	f := domain.ProjectFolder{ID: r.ID, OrgID: r.OrgID, ActorID: r.ActorID, Name: r.Name, Revision: r.Revision, IsDelete: r.IsDelete, DeleteTime: r.DeleteTime, CreateTime: r.CreateTime, UpdateTime: r.UpdateTime}
	if r.CoverProjectID != nil && r.CoverAssetID != nil {
		f.Cover = &domain.FolderCover{ProjectID: *r.CoverProjectID, AssetID: *r.CoverAssetID}
	} else if r.CoverProjectID != nil || r.CoverAssetID != nil {
		return f, workspacesource.ErrProjectDependencyUnavailable
	}
	return f, f.Validate()
}

func readFolder(tx *gorm.DB, actor identityapp.Principal, id uuid.UUID, deleted bool) (domain.ProjectFolder, error) {
	var row folderRow
	q := tx.Table("workspace.project_folder").
		Select("id, org_id, actor_id, name, cover_project_id, cover_asset_id, revision, is_delete, delete_time, create_time, update_time").
		Where("id = ? AND org_id = ? AND actor_id = ? AND owner_scope_id = ?", id, actor.OrgID, actor.ID, actor.ScopeID)
	if !deleted {
		q = q.Where("NOT is_delete")
	}
	read := q.Clauses(clause.Locking{Strength: "UPDATE"}).Scan(&row)
	if read.Error != nil {
		return domain.ProjectFolder{}, fmt.Errorf("read personal project directory: %w", read.Error)
	}
	if read.RowsAffected != 1 {
		return domain.ProjectFolder{}, domain.ErrProjectFolderNotFound
	}
	return row.folder()
}

// ChangeFolder commits all project transitions, assignments and receipts atomically.
func (s *FolderStore) ChangeFolder(ctx context.Context, actor identityapp.Principal, in application.FolderChangeInput, now time.Time) (application.FolderChangeResult, error) {
	if s == nil || s.db == nil || now.IsZero() {
		return application.FolderChangeResult{}, workspacesource.ErrProjectDependencyUnavailable
	}
	if err := in.Validate(); err != nil {
		return application.FolderChangeResult{}, err
	}
	request := struct {
		Contract string
		Org      uuid.UUID
		Scope    uuid.UUID
		Input    application.FolderChangeInput
	}{"workspace.folder.v2", actor.OrgID, actor.ScopeID, in}
	request.Input.RequestID = ""
	request.Input.IdempotencyKey = uuid.Nil
	if request.Input.Name != nil {
		name := strings.TrimSpace(*request.Input.Name)
		request.Input.Name = &name
	}
	raw, err := json.Marshal(request)
	if err != nil {
		return application.FolderChangeResult{}, fmt.Errorf("encode directory fingerprint: %w", err)
	}
	hash := sha256.Sum256(raw)
	fingerprint := hex.EncodeToString(hash[:])
	var out application.FolderChangeResult
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, actor, true); err != nil {
			return err
		}
		if err := LockProjectLibrary(ctx, tx, actor); err != nil {
			return err
		}
		var receipt struct {
			OrgID, OwnerScopeID uuid.UUID
			RequestSHA256       string
			ResponseBody        platformdb.JSONB
		}
		read := tx.Table("workspace.project_folder_command").
			Select("org_id, owner_scope_id, request_sha256, response_body").
			Where("actor_id = ? AND idem_key = ?", actor.ID, in.IdempotencyKey).
			Scan(&receipt)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected == 1 {
			if receipt.OrgID != actor.OrgID || receipt.OwnerScopeID != actor.ScopeID || receipt.RequestSHA256 != fingerprint {
				return workspacesource.ErrIdempotencyConflict
			}
			if err := json.Unmarshal(receipt.ResponseBody, &out); err != nil {
				return fmt.Errorf("decode directory receipt: %w", err)
			}
			return nil
		}
		lockedAt, err := readClockTimestamp(tx)
		if err != nil {
			return err
		}
		if lockedAt.After(now) {
			now = lockedAt.UTC()
		}
		switch in.Action {
		case "create":
			out, err = s.createFolder(ctx, tx, actor, in, now)
		case "patch":
			out, err = s.patchFolder(ctx, tx, actor, in, now)
		case "move":
			out, err = s.moveProjectFolder(ctx, tx, actor, in, now)
		case "recycle":
			out, err = s.recycleFolder(ctx, tx, actor, in, now)
		}
		if err != nil {
			return err
		}
		if err := folderAudit(tx, actor, in, out, now); err != nil {
			return err
		}
		body, err := json.Marshal(out)
		if err != nil {
			return err
		}
		return tx.Create(&projectFolderCommandRecord{
			ID:            uuid.New(),
			OrgID:         actor.OrgID,
			OwnerScopeID:  actor.ScopeID,
			ActorID:       actor.ID,
			IdemKey:       in.IdempotencyKey,
			Action:        in.Action,
			RequestSHA256: fingerprint,
			ResponseBody:  platformdb.JSONB(body),
			CreateTime:    now,
		}).Error
	})
	if err != nil {
		return application.FolderChangeResult{}, fmt.Errorf("personal directory transaction: %w", err)
	}
	return out, nil
}

func (s *FolderStore) requireCover(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, cover *domain.FolderCover) error {
	if cover == nil {
		return nil
	}
	if s.media == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	reader := s.media(tx)
	if reader == nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	asset, err := reader.Reference(ctx, actor, cover.ProjectID, cover.AssetID)
	if err != nil {
		return fmt.Errorf("verify directory cover: %w", err)
	}
	if asset.ID != cover.AssetID || asset.ProjectID != cover.ProjectID || asset.Kind != "image" {
		return domain.ErrProjectFolderCoverUnavailable
	}
	return nil
}

func (s *FolderStore) createFolder(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, in application.FolderChangeInput, now time.Time) (application.FolderChangeResult, error) {
	if err := s.requireCover(ctx, tx, actor, in.Cover); err != nil {
		return application.FolderChangeResult{}, err
	}
	f := domain.ProjectFolder{ID: uuid.New(), OrgID: actor.OrgID, ActorID: actor.ID, Name: strings.TrimSpace(*in.Name), Cover: in.Cover, Revision: 1, CreateTime: now, UpdateTime: now}
	var project, asset *uuid.UUID
	if f.Cover != nil {
		p, a := f.Cover.ProjectID, f.Cover.AssetID
		project, asset = &p, &a
	}
	if err := tx.Create(&projectFolderRecord{
		ID:             f.ID,
		OrgID:          f.OrgID,
		OwnerScopeID:   actor.ScopeID,
		ActorID:        f.ActorID,
		Name:           f.Name,
		CoverProjectID: project,
		CoverAssetID:   asset,
		CreateTime:     now,
		UpdateTime:     now,
	}).Error; err != nil {
		return application.FolderChangeResult{}, err
	}
	return application.FolderChangeResult{Folder: &f}, nil
}

func (s *FolderStore) patchFolder(ctx context.Context, tx *gorm.DB, actor identityapp.Principal, in application.FolderChangeInput, now time.Time) (application.FolderChangeResult, error) {
	f, err := readFolder(tx, actor, in.FolderID, false)
	if err != nil {
		return application.FolderChangeResult{}, err
	}
	if f.Revision != in.ExpectedRevision {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	if in.Name != nil {
		f.Name = strings.TrimSpace(*in.Name)
	}
	if in.SetCover {
		if err := s.requireCover(ctx, tx, actor, in.Cover); err != nil {
			return application.FolderChangeResult{}, err
		}
		f.Cover = in.Cover
	}
	f.Revision++
	f.UpdateTime = now
	var project, asset *uuid.UUID
	if f.Cover != nil {
		p, a := f.Cover.ProjectID, f.Cover.AssetID
		project, asset = &p, &a
	}
	write := tx.Table("workspace.project_folder").
		Where("id = ? AND org_id = ? AND actor_id = ? AND owner_scope_id = ? AND revision = ? AND NOT is_delete",
			f.ID, actor.OrgID, actor.ID, actor.ScopeID, in.ExpectedRevision).
		Updates(map[string]any{
			"name":             f.Name,
			"cover_project_id": project,
			"cover_asset_id":   asset,
			"revision":         f.Revision,
			"update_time":      now,
		})
	if write.Error != nil {
		return application.FolderChangeResult{}, write.Error
	}
	if write.RowsAffected != 1 {
		return application.FolderChangeResult{}, domain.ErrProjectFolderRevisionConflict
	}
	return application.FolderChangeResult{Folder: &f}, nil
}

var _ application.ProjectFoldersStore = (*FolderStore)(nil)
