package postgres

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func decodeProjectChangeReceipt(raw []byte, actor identityapp.Principal, input application.ProjectChangeInput, saved *application.ProjectSnapshot) error {
	if !utf8.Valid(raw) {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(saved); err != nil {
		return fmt.Errorf("decode project change receipt: %w", err)
	}
	if d.Decode(new(any)) != io.EOF || saved.CoverUnavailable || saved.Project.ID != input.Patch.ProjectID || saved.Project.OrgID != actor.OrgID || saved.Validate() != nil {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	p := saved.Project
	if p.Status != "active" && p.Status != "archived" || p.Revision < input.Patch.ExpectedRevision || p.Revision > input.Patch.ExpectedRevision+1 {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	if input.Action != "patch" && p.Revision != input.Patch.ExpectedRevision+1 {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	switch input.Action {
	case "patch":
		if p.Status != "active" || p.IsDelete ||
			(input.Patch.Name != nil && p.Name != strings.TrimSpace(*input.Patch.Name)) ||
			(input.Patch.Description != nil && p.Description != *input.Patch.Description) ||
			(input.Patch.AspectRatio != nil && p.AspectRatio != *input.Patch.AspectRatio) || (input.Patch.StylePresetID != nil && p.StylePresetID != *input.Patch.StylePresetID) ||
			(input.Patch.AllowOverseasModels != nil && p.AllowOverseasModels != *input.Patch.AllowOverseasModels) ||
			(input.Patch.SetCover && !application.SameProjectCover(input.Patch.CoverAssetID, p.CoverAssetID)) {
			return workspacesource.ErrProjectDependencyUnavailable
		}
	case "archive":
		if p.Status != "archived" || p.IsDelete {
			return workspacesource.ErrProjectDependencyUnavailable
		}
	case "unarchive":
		if p.Status != "active" || p.IsDelete {
			return workspacesource.ErrProjectDependencyUnavailable
		}
	case "delete":
		if !p.IsDelete {
			return workspacesource.ErrProjectDependencyUnavailable
		}
	case "restore":
		if p.IsDelete {
			return workspacesource.ErrProjectDependencyUnavailable
		}
	}
	return nil
}

func replayProjectChange(tx *gorm.DB, actor identityapp.Principal, input application.ProjectChangeInput, fingerprint string, saved *application.ProjectSnapshot) (bool, error) {
	var row struct {
		OrgID, ProjectID      uuid.UUID
		Action, RequestSHA256 string
		StatusCode            int
		ResponseBody          platformdb.JSONB
	}
	read := tx.Table("workspace.project_change_command").
		Select("org_id, project_id, action, request_sha256, status_code, response_body").
		Where("actor_id = ? AND idem_key = ?", actor.ID, input.IdempotencyKey).
		Scan(&row)
	if read.Error != nil {
		return false, fmt.Errorf("read permanent project change receipt: %w", read.Error)
	}
	if read.RowsAffected != 0 {
		if row.OrgID != actor.OrgID || row.ProjectID != input.Patch.ProjectID || row.Action != input.Action || row.RequestSHA256 != fingerprint || row.StatusCode != 200 {
			return false, workspacesource.ErrIdempotencyConflict
		}
		return true, decodeProjectChangeReceipt(row.ResponseBody, actor, input, saved)
	}
	return false, nil
}

func recordProjectChange(tx *gorm.DB, actor identityapp.Principal, input application.ProjectChangeInput, fingerprint string, saved application.ProjectSnapshot) error {
	saved.CoverUnavailable = false
	body, err := json.Marshal(saved)
	if err != nil {
		return fmt.Errorf("encode permanent project change receipt: %w", err)
	}
	return insertProjectChangeReceipt(tx, actor, input, fingerprint, body)
}

func insertProjectChangeReceipt(tx *gorm.DB, actor identityapp.Principal, input application.ProjectChangeInput, fingerprint string, raw []byte) error {
	result := tx.Create(&projectChangeCommandRecord{
		ID:            uuid.New(),
		OrgID:         actor.OrgID,
		ProjectID:     input.Patch.ProjectID,
		ActorID:       actor.ID,
		IdemKey:       input.IdempotencyKey,
		Action:        input.Action,
		RequestSHA256: fingerprint,
		StatusCode:    200,
		ResponseBody:  platformdb.JSONB(raw),
	})
	if result.Error != nil {
		return fmt.Errorf("persist permanent project change receipt: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return workspacesource.ErrProjectDependencyUnavailable
	}
	return nil
}
