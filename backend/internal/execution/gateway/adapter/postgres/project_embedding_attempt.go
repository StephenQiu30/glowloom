package postgres

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// ProjectEmbeddingAttempt resolves the immutable Attempt admitted by Store.Admit.
// Current supplier prices are irrelevant to settlement of an in-flight call.
func (s *Store) ProjectEmbeddingAttempt(ctx context.Context, actor, scope, project, request, attempt uuid.UUID) (application.Dispatch, error) {
	var out application.Dispatch
	var row struct {
		BudgetID         uuid.UUID
		State, InputHash string
		Model, Route     []byte
	}
	load := s.db.WithContext(ctx).Raw(`SELECT r.run_id AS budget_id,r.state,r.input_hash,r.contract AS model,a.contract AS route
	  FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id WHERE r.id=? AND a.id=?
	    AND r.scope_id=? AND r.actor_id=? AND r.project_id=? AND r.origin=?`, request, attempt, scope, actor, project, domain.EmbeddingOrigin).Scan(&row)
	if load.Error != nil {
		return out, load.Error
	}
	if load.RowsAffected != 1 || row.BudgetID == uuid.Nil {
		return out, domain.ErrForbidden
	}
	out.Call = domain.Call{ID: request, Actor: actor, Scope: scope, Project: project, Run: row.BudgetID, Hash: row.InputHash, Origin: domain.EmbeddingOrigin}
	out.Attempt, out.Record.State = attempt, row.State
	if json.Unmarshal(row.Model, &out.Call.Model) != nil || out.Call.Model.Protocol != domain.EmbeddingProtocol ||
		json.Unmarshal(row.Route, &out.Route) != nil || out.Route.Protocol != domain.EmbeddingProtocol {
		return application.Dispatch{}, domain.ErrInvalid
	}
	return out, nil
}
