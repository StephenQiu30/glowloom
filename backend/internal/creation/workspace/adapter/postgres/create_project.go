package postgres

import (
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
)

func createProjectRowsInTx(tx *gorm.DB, project domain.Project, ownerScope uuid.UUID) error {
	if err := insertProjectRow(tx, project, ownerScope); err != nil {
		return err
	}
	return initializeProjectActivityAndBudget(tx, project.ID, ownerScope)
}

func insertProjectRow(tx *gorm.DB, project domain.Project, ownerScope uuid.UUID) error {
	rec := projectRecord{
		ID:                project.ID,
		OrgID:             project.OrgID,
		OwnerScopeID:      ownerScope,
		StyleKey:          project.StyleKey,
		Name:              project.Name,
		Description:       project.Description,
		AspectRatio:       project.AspectRatio,
		StyleType:         project.StyleType,
		Resolution:        project.Resolution,
		IndependentCanvas: project.IndependentCanvas,
		IndependentMedia:  project.IndependentMedia,
		Status:            project.Status,
	}
	if project.OwnerID != uuid.Nil {
		ownerID := project.OwnerID
		rec.OwnerID = &ownerID
	}
	if project.CanvasID != uuid.Nil {
		canvasID := project.CanvasID
		rec.InitialCanvasID = &canvasID
	}
	if project.StyleSubtype != "" {
		subtype := project.StyleSubtype
		rec.StyleSubtype = &subtype
	}
	if project.StylePresetID != uuid.Nil {
		presetID := project.StylePresetID
		rec.StylePresetID = &presetID
	}
	inserted := tx.Select(
		"id", "org_id", "name", "description", "aspect_ratio", "style_type",
		"style_subtype", "style_preset_id", "resolution", "owner_id", "initial_canvas_id",
		"style_key", "owner_scope_id", "independent_canvas", "independent_media", "status",
	).Create(&rec)
	if inserted.Error != nil {
		return fmt.Errorf("insert project: %w", inserted.Error)
	}
	if inserted.RowsAffected != 1 {
		return fmt.Errorf("insert project: inserted %d rows", inserted.RowsAffected)
	}
	return nil
}

func initializeProjectActivityAndBudget(tx *gorm.DB, projectID, ownerScope uuid.UUID) error {
	var createdAt time.Time
	read := tx.Table("workspace.project").Select("create_time").Where("id = ?", projectID).Scan(&createdAt)
	if read.Error != nil {
		return fmt.Errorf("read project create_time: %w", read.Error)
	}
	if read.RowsAffected == 1 {
		if err := tx.Create(&projectActivityRecord{
			ProjectID:  projectID,
			ModifiedAt: createdAt,
			Basis:      "created",
		}).Error; err != nil {
			return fmt.Errorf("insert initial project activity: %w", err)
		}
	}
	// Keep the storage budget ledger while projects without an explicit cap
	// are constrained by their wallet. The sentinel is JSON-safe.
	if err := ensureCreationWallet(tx, ownerScope); err != nil {
		return fmt.Errorf("ensure project owner's wallet: %w", err)
	}
	budget := tx.Create(&budgetRecord{
		ID:          uuid.New(),
		ProjectID:   projectID,
		LimitMicros: billingdomain.UncappedBudgetMicros,
	})
	if budget.Error != nil {
		return fmt.Errorf("insert initial project budget: %w", budget.Error)
	}
	if budget.RowsAffected != 1 {
		return fmt.Errorf("insert initial project budget: inserted %d rows", budget.RowsAffected)
	}
	return nil
}

func requireUsablePreset(tx *gorm.DB, project domain.Project, scope uuid.UUID) error {
	if project.StylePresetID == uuid.Nil {
		return nil
	}
	if err := ensureOfficialStyle(tx, project.OrgID, scope, project.StylePresetID); err != nil {
		return err
	}
	var row struct {
		StyleType    string
		StyleSubtype *string
	}
	result := tx.Table("workspace.style_preset").
		Select("style_type, style_subtype").
		Where("owner_user_id IS NULL AND id = ? AND org_id = ? AND owner_scope_id = ? AND NOT is_delete",
			project.StylePresetID, project.OrgID, scope).
		Where("(project_id IS NULL OR project_id = ?)", project.ID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&row)
	if result.Error != nil {
		return fmt.Errorf("check project style preset: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return ErrStylePresetNotFound
	}
	subtype := ""
	if row.StyleSubtype != nil {
		subtype = *row.StyleSubtype
	}
	if row.StyleType != project.StyleType || subtype != project.StyleSubtype {
		return ErrStylePresetMismatch
	}
	return nil
}
