package agent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	project "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

const productReadTool = "product_brief_read"

func liveProduct(ctx context.Context, tx *gorm.DB, s domain.Scope, id uuid.UUID) (project.ProductBrief, error) {
	b, err := Products(tx).ReadLocked(ctx, tx, s.ProjectID, id)
	if errors.Is(err, project.ErrBriefUnavailable) || errors.Is(err, project.ErrBriefInvalid) {
		return b, domain.ErrNotFound
	}
	return b, err
}

func validateProduct(ctx context.Context, tx *gorm.DB, s domain.Scope, id uuid.UUID) error {
	_, err := liveProduct(ctx, tx, s, id)
	return err
}

func readProduct(ctx context.Context, tx *gorm.DB, s domain.Scope, in domain.CallInput) (domain.CallResult, error) {
	var args map[string]json.RawMessage
	if in.MaxMicros != 0 || json.Unmarshal(in.Input, &args) != nil || args == nil || len(args) != 0 {
		return domain.CallResult{}, domain.ErrInvalid
	}
	id, _, err := agentpg.CreativeBrief(tx, in.Grant.RootRunID, productReadTool)
	if err != nil {
		return domain.CallResult{}, err
	}
	if id == nil {
		return domain.CallResult{}, domain.ErrNotFound
	}
	current, err := liveProduct(ctx, tx, s, *id)
	if err != nil {
		return domain.CallResult{}, err
	}
	raw, err := json.Marshal(current)
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, err
}

func productDraft(tx *gorm.DB, s domain.Scope, run uuid.UUID, in appendCanvasDraftsInput) (*uuid.UUID, error) {
	id, read, err := agentpg.CreativeBrief(tx, run, productReadTool)
	if err != nil {
		return nil, err
	}
	if in.SourceRunID != run {
		source, _, err := agentpg.CreativeBrief(tx, in.SourceRunID, productReadTool)
		if err != nil {
			return nil, err
		}
		if source != nil && (id == nil || *source != *id) || source == nil && id != nil {
			return nil, domain.ErrConflict
		}
	}
	if id == nil {
		return nil, nil
	}
	if !read || in.Source != nil || len(in.Cards) != 3 {
		return nil, domain.ErrInvalid
	}
	for _, c := range in.Cards {
		if c.Kind != "shot" {
			return nil, domain.ErrInvalid
		}
	}
	return id, validateProduct(tx.Statement.Context, tx, s, *id)
}
