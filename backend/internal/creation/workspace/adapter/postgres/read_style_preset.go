package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ListStylePresets returns organization presets and, when requested, presets
// owned by one live project in that organization.
func (s *Store) ListStylePresets(ctx context.Context, actor identityapp.Principal, projectID *uuid.UUID) ([]domain.StylePreset, error) {
	if s == nil || s.db == nil {
		return nil, ErrUnavailable
	}
	if projectID != nil && *projectID == uuid.Nil {
		return nil, ErrProjectNotFound
	}
	var presets []domain.StylePreset
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requireScope(ctx, tx, actor, false); err != nil {
			return err
		}
		query := tx.Table("workspace.style_preset").
			Select("id, org_id, project_id, name, style_type, style_subtype, prompt_fragment, negative_prompt, array_to_json(reference_asset_ids)::text AS reference_asset_ids_json").
			Where("owner_user_id IS NULL AND org_id = ? AND owner_scope_id = ? AND NOT is_delete", actor.OrgID, actor.ScopeID)
		if projectID != nil {
			if err := s.authorizeProject(ctx, tx, actor, *projectID, false); err != nil {
				return err
			}
			var visible int
			result := tx.Table("workspace.project").
				Select("1").
				Where("id = ? AND org_id = ? AND NOT is_delete AND status IN ?", *projectID, actor.OrgID, []string{"active", "archived"}).
				Clauses(clause.Locking{Strength: "SHARE"}).
				Scan(&visible)
			if result.Error != nil {
				return fmt.Errorf("check style preset project: %w", result.Error)
			}
			if result.RowsAffected != 1 {
				return ErrProjectNotFound
			}
			query = query.Where("(project_id IS NULL OR project_id = ?)", *projectID)
		} else {
			query = query.Where("project_id IS NULL")
		}
		var rows []struct {
			ID                    uuid.UUID
			OrgID                 uuid.UUID
			ProjectID             *uuid.UUID
			Name                  string
			StyleType             string
			StyleSubtype          *string
			PromptFragment        string
			NegativePrompt        string
			ReferenceAssetIDsJSON string
		}
		if err := query.Order("name, id").Scan(&rows).Error; err != nil {
			return fmt.Errorf("list style presets: %w", err)
		}
		presets = make([]domain.StylePreset, 0, len(rows))
		for _, row := range rows {
			preset := domain.StylePreset{
				ID: row.ID, OrgID: row.OrgID, Name: row.Name, StyleType: row.StyleType,
				PromptFragment: row.PromptFragment, NegativePrompt: row.NegativePrompt,
			}
			if row.ProjectID != nil {
				preset.ProjectID = *row.ProjectID
			}
			if row.StyleSubtype != nil {
				preset.StyleSubtype = *row.StyleSubtype
			}
			if err := json.Unmarshal([]byte(row.ReferenceAssetIDsJSON), &preset.ReferenceAssetIDs); err != nil {
				return fmt.Errorf("decode style preset reference assets: %w", err)
			}
			presets = append(presets, preset)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("read style presets: %w", err)
	}
	return presets, nil
}
