package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// MediaReferenceGuard reads only workspace-owned current and permanent historical facts.
type MediaReferenceGuard struct {
	tx     *gorm.DB
	access *ProjectContentAccessStore
}

// NewMediaReferenceGuard keeps authority and reference locks in the caller's transaction.
func NewMediaReferenceGuard(tx *gorm.DB) *MediaReferenceGuard { return &MediaReferenceGuard{tx: tx} }

// NewScopedMediaReferenceGuard binds current request authority to reference checks.
func NewScopedMediaReferenceGuard(tx *gorm.DB, access *ProjectContentAccessStore) *MediaReferenceGuard {
	return &MediaReferenceGuard{tx: tx, access: access}
}

// HasMediaReferences includes recycled directories, old covers and retained style presets.
func (g *MediaReferenceGuard) HasMediaReferences(ctx context.Context, actor identityapp.Principal, project, asset uuid.UUID) (bool, error) {
	if g == nil || g.tx == nil || g.access == nil || asset == uuid.Nil {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	if _, err := g.access.Authorize(ctx, actor, project, false); err != nil {
		return false, err
	}
	tx := g.tx.WithContext(ctx)
	var count int64
	if err := tx.Table("workspace.project").
		Where("id = ? AND org_id = ? AND cover_asset_id = ?", project, actor.OrgID, asset).
		Limit(1).Count(&count).Error; err != nil {
		return false, fmt.Errorf("read current workspace media references: %w", err)
	}
	if count > 0 {
		return true, nil
	}
	if err := tx.Table("workspace.style_preset").
		Where("org_id = ? AND (project_id = ? OR project_id IS NULL) AND ?::uuid = ANY(reference_asset_ids)", actor.OrgID, project, asset).
		Limit(1).Count(&count).Error; err != nil {
		return false, fmt.Errorf("read current workspace media references: %w", err)
	}
	if count > 0 {
		return true, nil
	}
	if err := tx.Table("workspace.project_folder").
		Where("org_id = ? AND cover_project_id = ? AND cover_asset_id = ?", actor.OrgID, project, asset).
		Limit(1).Count(&count).Error; err != nil {
		return false, fmt.Errorf("read current workspace media references: %w", err)
	}
	if count > 0 {
		return true, nil
	}
	const maxFacts = 100000
	// Preserve the existing per-family row, combined history and single-body
	// budgets, but check them in SQL before any payload reaches this process.
	type historyBudget struct{ Facts, Bytes, Largest int64 }
	var projectBudget, folderBudget historyBudget
	projectSub := tx.Table("workspace.project_change_command").
		Select("octet_length(response_body::text) AS size").
		Where("org_id = ? AND project_id = ?", actor.OrgID, project).
		Limit(maxFacts + 1)
	if err := tx.Table("(?) AS retained", projectSub).
		Select("count(*) AS facts, coalesce(sum(size), 0) AS bytes, coalesce(max(size), 0) AS largest").
		Scan(&projectBudget).Error; err != nil {
		return false, fmt.Errorf("bound permanent workspace reference history: %w", err)
	}
	folderSub := tx.Table("workspace.project_folder_command").
		Select("octet_length(response_body::text) AS size").
		Where("org_id = ?", actor.OrgID).
		Limit(maxFacts + 1)
	if err := tx.Table("(?) AS retained", folderSub).
		Select("count(*) AS facts, coalesce(sum(size), 0) AS bytes, coalesce(max(size), 0) AS largest").
		Scan(&folderBudget).Error; err != nil {
		return false, fmt.Errorf("bound permanent workspace reference history: %w", err)
	}
	if projectBudget.Facts > maxFacts || folderBudget.Facts > maxFacts ||
		projectBudget.Bytes+folderBudget.Bytes > 64<<20 ||
		projectBudget.Largest > 1<<20 || folderBudget.Largest > 1<<20 {
		return false, workspacesource.ErrProjectDependencyUnavailable
	}
	// A concurrent directory writer may append after preflight. Each body is
	// capped in SQL and each row is consumed immediately through the same
	// budgets, without retaining an unvalidated array on the caller connection.
	projectFacts, folderFacts, totalBytes := 0, 0, 0
	scanFamily := func(family string, q *gorm.DB) (bool, error) {
		rows, err := q.Rows()
		if err != nil {
			return false, fmt.Errorf("read permanent workspace reference history: %w", err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var actorID uuid.UUID
			var action string
			var body []byte
			if err := rows.Scan(&actorID, &action, &body); err != nil {
				return false, fmt.Errorf("scan permanent workspace reference history: %w", err)
			}
			totalBytes += len(body)
			switch family {
			case "project":
				projectFacts++
			case "folder":
				folderFacts++
			default:
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
			if projectFacts > maxFacts || folderFacts > maxFacts || totalBytes > 64<<20 || len(body) == 0 {
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
			if family == "project" {
				var saved application.ProjectSnapshot
				if decodeWorkspaceReferenceHistory(body, &saved) != nil || saved.Validate() != nil || saved.Project.ID != project || saved.Project.OrgID != actor.OrgID {
					return false, workspacesource.ErrProjectDependencyUnavailable
				}
				if saved.Project.CoverAssetID != nil && *saved.Project.CoverAssetID == asset {
					return true, nil
				}
				continue
			}
			switch action {
			case "create", "patch", "move", "recycle":
			default:
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
			var saved application.FolderChangeResult
			if decodeWorkspaceReferenceHistory(body, &saved) != nil {
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
			if saved.Folder != nil {
				if saved.Folder.Validate() != nil || saved.Folder.OrgID != actor.OrgID || saved.Folder.ActorID != actorID {
					return false, workspacesource.ErrProjectDependencyUnavailable
				}
				if saved.Folder.Cover != nil && saved.Folder.Cover.ProjectID == project && saved.Folder.Cover.AssetID == asset {
					return true, nil
				}
			} else if action != "move" {
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
			if saved.Placement != nil && (saved.Placement.Validate() != nil || saved.Placement.OrgID != actor.OrgID || saved.Placement.ActorID != actorID) {
				return false, workspacesource.ErrProjectDependencyUnavailable
			}
		}
		if err := rows.Err(); err != nil {
			return false, fmt.Errorf("read permanent workspace reference history: %w", err)
		}
		if err := rows.Close(); err != nil {
			return false, fmt.Errorf("close permanent workspace reference history: %w", err)
		}
		return false, nil
	}
	found, err := scanFamily("project", tx.Table("workspace.project_change_command").
		Select("actor_id, action, CASE WHEN octet_length(response_body::text) BETWEEN 1 AND 1048576 THEN response_body ELSE NULL END AS body").
		Where("org_id = ? AND project_id = ?", actor.OrgID, project).
		Order("id").
		Limit(maxFacts+1))
	if err != nil || found {
		return found, err
	}
	return scanFamily("folder", tx.Table("workspace.project_folder_command").
		Select("actor_id, action, CASE WHEN octet_length(response_body::text) BETWEEN 1 AND 1048576 THEN response_body ELSE NULL END AS body").
		Where("org_id = ?", actor.OrgID).
		Order("id").
		Limit(maxFacts+1))
}
func decodeWorkspaceReferenceHistory(raw []byte, out any) error {
	if len(raw) == 0 || len(raw) > 1<<20 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return nil
}
