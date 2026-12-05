package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

const agentGatewayOrigin = "agent_gateway"

// AgentDispatchPlanInput describes an Agent Runtime Gateway admission request.
type AgentDispatchPlanInput struct {
	Actor           uuid.UUID
	Scope           uuid.UUID
	Project         uuid.UUID
	Run             uuid.UUID
	DispatchID      uuid.UUID
	IdempotencyKey  string
	InputHash       string
	ModelKey        string
	Capability      string
	MaxOutputTokens int64
	PreparedCall    *domain.Call
}

// AgentDispatchCandidate carries one active candidate route with its sealed credential.
type AgentDispatchCandidate struct {
	Route          domain.Route
	Concurrency    int32
	RequestsPerMin int32
}

// AgentDispatchPlan is the authorized freeze and candidate channel list returned to Agent.
type AgentDispatchPlan struct {
	Model      domain.Model
	FreezeID   uuid.UUID
	Candidates []AgentDispatchCandidate
	DeadlineMS int64
}

// AgentDispatchSettleInput reports an Agent Runtime Gateway terminal execution outcome.
type AgentDispatchSettleInput struct {
	Scope             uuid.UUID
	Actor             uuid.UUID
	Project           uuid.UUID
	Origin            string
	DispatchID        uuid.UUID
	AttemptID         uuid.UUID
	FreezeID          uuid.UUID
	ChannelID         uuid.UUID
	ProviderRequestID string
	Status            string
	FinishReason      string
	ErrorCode         string
	UsageSource       string
	Usage             domain.Usage
	RawUsageJSON      []byte
}

// AgentDispatchSettleResult is the authoritative Go settlement outcome.
type AgentDispatchSettleResult struct {
	SettlementStatus string
	ReceiptID        uuid.UUID
}

// ResolveAgentDispatchPlan atomically authorizes the caller, freezes worst-case
// credits under (scope_id, idempotency_key), and lists eligible active candidate routes.
func (s *Store) ResolveAgentDispatchPlan(ctx context.Context, in AgentDispatchPlanInput) (AgentDispatchPlan, error) {
	var out AgentDispatchPlan
	if s == nil || s.db == nil {
		return out, domain.ErrUnavailable
	}
	if in.Actor == uuid.Nil || in.Scope == uuid.Nil || in.Actor != s.actor.ID ||
		in.IdempotencyKey == "" || len(in.IdempotencyKey) > 160 ||
		len(in.InputHash) != 64 || strings.TrimSpace(in.ModelKey) == "" {
		return out, domain.ErrInvalid
	}
	capability := strings.TrimSpace(in.Capability)
	if capability == "" {
		capability = "text"
	}
	if capability != "text" && capability != "embedding" {
		return out, domain.ErrInvalid
	}
	if in.PreparedCall != nil {
		call := in.PreparedCall
		if capability != "embedding" || call.ID == uuid.Nil || call.Actor != in.Actor || call.Scope != in.Scope ||
			call.Project != in.Project || call.Run != in.Run || call.Key != in.IdempotencyKey || call.Hash != in.InputHash ||
			call.Model.Name != strings.TrimSpace(in.ModelKey) || call.Model.Protocol != domain.EmbeddingProtocol ||
			call.Origin != domain.EmbeddingOrigin || call.Limit < 0 || call.Model.Validate() != nil {
			return out, domain.ErrInvalid
		}
	}
	requestID := in.DispatchID
	if requestID == uuid.Nil {
		requestID = uuid.New()
	}

	const defaultDeadlineMS = int64(180_000)

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, in.Scope, in.Project, false); err != nil {
			return err
		}
		if err := tx.Exec("INSERT INTO ai.account(scope_id) VALUES(?) ON CONFLICT DO NOTHING", in.Scope).Error; err != nil {
			return err
		}
		var account walletBalance
		if err := lockWallet(tx, in.Scope, &account); err != nil {
			return err
		}

		// Idempotent replay on (scope_id, idempotency_key).
		var prior struct {
			ID        uuid.UUID
			ActorID   uuid.UUID
			ProjectID *uuid.UUID
			RunID     *uuid.UUID
			Origin    string
			InputHash string
			State     string
			Contract  []byte
		}
		r := tx.Raw(
			"SELECT id,actor_id,project_id,run_id,origin,input_hash,state,contract FROM ai.request WHERE scope_id=? AND idempotency_key=? FOR UPDATE",
			in.Scope, in.IdempotencyKey,
		).Scan(&prior)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			if prior.InputHash != in.InputHash {
				return domain.ErrConflict
			}
			// A project dispatch grants a single upstream send, not replayable credentials.
			if in.PreparedCall != nil || prior.Origin == domain.EmbeddingOrigin {
				return domain.ErrConflict
			}
			var model domain.Model
			if json.Unmarshal(prior.Contract, &model) != nil || model.Validate() != nil {
				return domain.ErrInvalid
			}
			candidates, err := loadAgentCandidates(tx, model)
			if err != nil {
				return err
			}
			out = AgentDispatchPlan{
				Model:      model,
				FreezeID:   prior.ID,
				Candidates: candidates,
				DeadlineMS: defaultDeadlineMS,
			}
			return nil
		}

		var model domain.Model
		if in.PreparedCall != nil {
			model = in.PreparedCall.Model
		} else {
			resolvedModel, err := lookupAgentModel(tx, strings.TrimSpace(in.ModelKey), capability)
			if err != nil {
				return err
			}
			model = resolvedModel
		}
		candidates, err := loadAgentCandidates(tx, model)
		if err != nil {
			return err
		}
		if len(candidates) == 0 {
			return domain.ErrUnavailable
		}

		now := time.Now().UTC()
		deadline := now.Add(time.Duration(defaultDeadlineMS) * time.Millisecond)
		if !model.Price.AvailableAt(now) || !model.Price.AvailableAt(deadline) {
			return domain.ErrUnavailable
		}

		var limit int64
		if in.PreparedCall != nil {
			limit = in.PreparedCall.Limit
		} else {
			maxOutput := in.MaxOutputTokens
			if capability == "embedding" {
				maxOutput = 0
			} else if maxOutput <= 0 || maxOutput > model.MaxOutput {
				maxOutput = model.MaxOutput
			}
			amountMicros, err := model.Price.UpperCost(model.MaxInput, maxOutput)
			if err != nil {
				return err
			}
			limit, err = domain.Credits(amountMicros)
			if err != nil {
				return err
			}
		}
		if account.Available < limit {
			return domain.ErrFunds
		}

		contract, err := json.Marshal(model)
		if err != nil {
			return err
		}

		call := domain.Call{
			ID:       requestID,
			Scope:    in.Scope,
			Actor:    in.Actor,
			Project:  in.Project,
			Run:      in.Run,
			Key:      in.IdempotencyKey,
			Hash:     in.InputHash,
			Model:    model,
			Limit:    limit,
			Origin:   agentGatewayOrigin,
			Deadline: deadline,
		}
		if in.PreparedCall != nil {
			call = *in.PreparedCall
			call.ID = requestID
			call.Deadline = deadline
		}
		if err := s.syncRunLimit(ctx, tx, call); err != nil {
			return err
		}
		if err := budgetChange(tx, call, limit, 0); err != nil {
			return err
		}
		res := tx.Exec(
			"UPDATE ai.account SET available=?,held=?,version=version+1 WHERE scope_id=? AND version=?",
			account.Available-limit, account.Held+limit, in.Scope, account.Version,
		)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return domain.ErrConflict
		}
		if err := tx.Exec(
			`INSERT INTO ai.request(id,scope_id,actor_id,project_id,run_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state)
			 VALUES(?,?,?,?,?,?,?,?,?,?::jsonb,false,?,'sending')`,
			requestID, in.Scope, in.Actor, nullable(in.Project), nullable(in.Run),
			call.Origin, in.IdempotencyKey, in.InputHash, model.ID, string(contract), deadline,
		).Error; err != nil {
			return err
		}
		if err := tx.Exec("INSERT INTO ai.hold(request_id,amount) VALUES(?,?)", requestID, limit).Error; err != nil {
			return err
		}
		if err := money(tx, call, "freeze", -limit, limit, 0); err != nil {
			return err
		}
		if err := taskruntime.Enqueue(ctx, tx, "ai.recover", requestID.String(), deadline.Add(15*time.Second)); err != nil {
			return err
		}

		out = AgentDispatchPlan{
			Model:      model,
			FreezeID:   requestID,
			Candidates: candidates,
			DeadlineMS: defaultDeadlineMS,
		}
		return nil
	})
	return out, err
}

// SettleAgentDispatch settles, releases, or marks reconciliation_required for an
// Agent Runtime Gateway dispatch under exact wallet/hold lock ordering.
func (s *Store) SettleAgentDispatch(ctx context.Context, in AgentDispatchSettleInput) (AgentDispatchSettleResult, error) {
	var out AgentDispatchSettleResult
	if s == nil || s.db == nil {
		return out, domain.ErrUnavailable
	}
	if in.FreezeID == uuid.Nil {
		return out, domain.ErrInvalid
	}

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var reqRow struct {
			ScopeID, ActorID uuid.UUID
			ProjectID, RunID *uuid.UUID
			Origin           string
			InputHash        string
			Contract         []byte
			State            string
		}
		r := tx.Raw(
			"SELECT scope_id,actor_id,project_id,run_id,origin,input_hash,contract,state FROM ai.request WHERE id=?",
			in.FreezeID,
		).Scan(&reqRow)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		if in.Scope != uuid.Nil && reqRow.ScopeID != in.Scope {
			return domain.ErrForbidden
		}
		origin := in.Origin
		if origin == "" {
			origin = agentGatewayOrigin
		}
		if reqRow.Origin != origin || in.Actor != uuid.Nil && reqRow.ActorID != in.Actor || in.Project != uuid.Nil &&
			(reqRow.ProjectID == nil || *reqRow.ProjectID != in.Project) {
			return domain.ErrForbidden
		}

		var account walletBalance
		if err := lockWallet(tx, reqRow.ScopeID, &account); err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.request WHERE id=? FOR UPDATE", in.FreezeID).Error; err != nil {
			return err
		}

		record, err := scanRecord(tx, in.FreezeID)
		if err != nil {
			return err
		}
		if record.State == "settled" {
			out = AgentDispatchSettleResult{SettlementStatus: "settled", ReceiptID: in.FreezeID}
			return nil
		}
		if record.State == "released" {
			out = AgentDispatchSettleResult{SettlementStatus: "released", ReceiptID: in.FreezeID}
			return nil
		}

		var model domain.Model
		if json.Unmarshal(reqRow.Contract, &model) != nil {
			return domain.ErrInvalid
		}
		if in.Origin == domain.EmbeddingOrigin && model.Protocol != domain.EmbeddingProtocol {
			return domain.ErrForbidden
		}
		call := domain.Call{
			ID:    in.FreezeID,
			Scope: reqRow.ScopeID,
			Actor: reqRow.ActorID,
			Hash:  reqRow.InputHash,
		}
		if reqRow.ProjectID != nil {
			call.Project = *reqRow.ProjectID
		}
		if reqRow.RunID != nil {
			call.Run = *reqRow.RunID
		}

		// Case 1: Proven pre-send failure -> safely release full hold.
		if in.Status == "failed_pre_send" {
			if err := releaseHeld(tx, call, &record); err != nil {
				return err
			}
			out = AgentDispatchSettleResult{SettlementStatus: "released", ReceiptID: in.FreezeID}
			return nil
		}

		// Case 2: Proven success with authoritative provider usage -> settle actual charge.
		if in.Status == "succeeded" && in.UsageSource == "provider_usage" {
			if err := in.Usage.Validate(); err != nil {
				return markAgentReconciliation(tx, in.FreezeID, &out)
			}
			receipt, err := buildAgentReceipt(tx, in)
			if err != nil {
				return markAgentReconciliation(tx, in.FreezeID, &out)
			}
			if err := persistAgentAttemptReceipt(tx, in, receipt); err != nil {
				return err
			}
			record.Receipt = &receipt
			if err := settleWallet(tx, call, model, account, &record); err != nil {
				return err
			}
			if err := tx.Exec(
				"UPDATE ai.request SET state='settled',updated_at=clock_timestamp() WHERE id=?",
				in.FreezeID,
			).Error; err != nil {
				return err
			}
			out = AgentDispatchSettleResult{SettlementStatus: "settled", ReceiptID: in.FreezeID}
			return nil
		}

		// Case 3: Ambiguous outcome / missing usage / post-send error -> keep freeze for reconciliation.
		return markAgentReconciliation(tx, in.FreezeID, &out)
	})
	return out, err
}

func markAgentReconciliation(tx *gorm.DB, requestID uuid.UUID, out *AgentDispatchSettleResult) error {
	if err := tx.Exec(
		"UPDATE ai.request SET state='unknown',updated_at=clock_timestamp() WHERE id=? AND state IN ('sending','pending')",
		requestID,
	).Error; err != nil {
		return err
	}
	*out = AgentDispatchSettleResult{
		SettlementStatus: "reconciliation_required",
		ReceiptID:        requestID,
	}
	return nil
}

func lookupAgentModel(tx *gorm.DB, modelKey, capability string) (domain.Model, error) {
	protocols := []string{"chat", "responses", "messages"}
	if capability == "embedding" {
		protocols = []string{"embedding", domain.EmbeddingProtocol}
	}
	var rows []struct{ Document []byte }
	if err := tx.Raw(
		"SELECT document FROM ai.model_current WHERE name=? AND enabled AND document->>'protocol' IN ? ORDER BY id LIMIT 2",
		modelKey, protocols,
	).Scan(&rows).Error; err != nil {
		return domain.Model{}, err
	}
	if len(rows) != 1 {
		return domain.Model{}, domain.ErrUnavailable
	}
	var m domain.Model
	if json.Unmarshal(rows[0].Document, &m) != nil || m.Validate() != nil {
		return domain.Model{}, domain.ErrUnavailable
	}
	return m, nil
}

func loadAgentCandidates(tx *gorm.DB, model domain.Model) ([]AgentDispatchCandidate, error) {
	var rows []struct {
		ID, CredentialID uuid.UUID
		QuotaGroup       string
		Document         []byte
		KeyID            string
		SupplierID       uuid.UUID
		Ciphertext       []byte
		Concurrency      int32
		RequestsPerMin   int32
	}
	err := tx.Raw(`SELECT r.id,r.credential_id,r.quota_group,current_route.document,
		c.key_id,c.supplier_id,c.ciphertext,q.concurrency,q.requests_per_minute AS requests_per_min
		FROM ai.route r
		JOIN ai.route_current current_route ON current_route.id=r.id
		JOIN ai.credential c ON c.id=r.credential_id AND c.state='active'
		JOIN ai.quota q ON q.name=r.quota_group
		WHERE r.model_id=? AND r.enabled AND r.deleted_at IS NULL
		  AND (q.cooldown_until IS NULL OR q.cooldown_until<=clock_timestamp())
		ORDER BY r.priority,r.id FOR SHARE OF r,c`, model.ID).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]AgentDispatchCandidate, 0, len(rows))
	for _, row := range rows {
		var route domain.Route
		if json.Unmarshal(row.Document, &route) != nil ||
			route.ID != row.ID ||
			route.ModelID != model.ID ||
			route.Credential != row.CredentialID ||
			route.Supplier != row.SupplierID ||
			route.Group != row.QuotaGroup ||
			route.Protocol != model.Protocol ||
			route.Purchase.Validate() != nil {
			continue
		}
		if model.PurchaseCap > 0 {
			cost, err := application.PurchaseBound(model, route.Purchase)
			if err != nil || cost > model.PurchaseCap {
				continue
			}
		}
		route.KeyID = row.KeyID
		route.Ciphertext = row.Ciphertext
		out = append(out, AgentDispatchCandidate{
			Route:          route,
			Concurrency:    row.Concurrency,
			RequestsPerMin: row.RequestsPerMin,
		})
	}
	return out, nil
}

func buildAgentReceipt(tx *gorm.DB, in AgentDispatchSettleInput) (domain.Receipt, error) {
	var purchaseMicros int64
	if in.ChannelID != uuid.Nil {
		var routeRow struct{ Document []byte }
		r := tx.Raw("SELECT document FROM ai.route_current WHERE id=?", in.ChannelID).Scan(&routeRow)
		if r.Error != nil {
			return domain.Receipt{}, r.Error
		}
		if r.RowsAffected == 1 {
			var route domain.Route
			if json.Unmarshal(routeRow.Document, &route) == nil && route.Purchase.Validate() == nil {
				cost, err := route.Purchase.Cost(in.Usage)
				if err != nil {
					return domain.Receipt{}, err
				}
				purchaseMicros = cost
			}
		}
	}
	body := in.RawUsageJSON
	if len(body) == 0 || !json.Valid(body) {
		body = json.RawMessage(`{}`)
	}
	return domain.Receipt{
		Body:           body,
		Usage:          in.Usage,
		UpstreamID:     in.ProviderRequestID,
		PurchaseMicros: purchaseMicros,
	}, nil
}

func persistAgentAttemptReceipt(tx *gorm.DB, in AgentDispatchSettleInput, receipt domain.Receipt) error {
	if in.ChannelID == uuid.Nil {
		return nil
	}
	var routeRow struct {
		ID           uuid.UUID
		CredentialID uuid.UUID
		QuotaGroup   string
		Document     []byte
	}
	r := tx.Raw(
		"SELECT r.id,r.credential_id,r.quota_group,c.document FROM ai.route r JOIN ai.route_current c ON c.id=r.id WHERE r.id=?",
		in.ChannelID,
	).Scan(&routeRow)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return nil
	}
	rawReceipt, err := json.Marshal(receipt)
	if err != nil {
		return err
	}
	digest := domain.Digest(rawReceipt)
	attemptID := in.AttemptID
	if attemptID == uuid.Nil {
		attemptID = uuid.New()
	}
	if err := tx.Exec(
		`INSERT INTO ai.attempt(id,request_id,number,route_id,credential_id,quota_group,contract,state,received_at,receipt,digest)
		 VALUES(?,?,1,?,?,?,?::jsonb,'received',clock_timestamp(),?::jsonb,?)
		 ON CONFLICT (request_id, number) DO UPDATE
		 SET state='received', received_at=clock_timestamp(), receipt=EXCLUDED.receipt, digest=EXCLUDED.digest
		 WHERE ai.attempt.receipt IS NULL`,
		attemptID, in.FreezeID, routeRow.ID, routeRow.CredentialID, routeRow.QuotaGroup,
		string(routeRow.Document), string(rawReceipt), digest,
	).Error; err != nil {
		return fmt.Errorf("persist agent gateway attempt: %w", err)
	}
	return nil
}

// IsGatewayFundsError helps adapters map domain.ErrFunds/ErrBudget consistently.
func IsGatewayFundsError(err error) bool {
	return errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget)
}
