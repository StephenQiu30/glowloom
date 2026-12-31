package postgres

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

const agentGatewayOrigin = "agent_gateway"

// VerifyGrantRelease asks for a durable decision. It cannot release a hold.
const VerifyGrantRelease = "verify_grant_release"

// AgentDispatchPlanInput describes an Agent Runtime Gateway admission request.
type AgentDispatchPlanInput struct {
	ProtocolVersion         int
	Actor                   uuid.UUID
	Scope                   uuid.UUID
	Project                 uuid.UUID
	Run                     uuid.UUID
	DispatchID              uuid.UUID
	IdempotencyKey          string
	InputHash               string
	ModelKey                string
	ModelRelease            uuid.UUID
	Capability              string
	MaxOutputTokens         int64
	InputBytes              int64
	Stream, Tools, HasMedia bool
}

// AgentDispatchCandidate retains the shared Agent and SDK member contract.
type AgentDispatchCandidate = application.GatewayCandidate

// AgentDispatchPlan retains the shared Agent and SDK dispatch contract.
type AgentDispatchPlan = application.GatewayPlan

// AgentDispatchSettleInput reports an Agent Runtime Gateway terminal execution outcome.
type AgentDispatchSettleInput struct {
	PurchaseVersionID                   string
	RouteID                             string
	Actor, Project, Run, DispatchID     uuid.UUID
	CredentialVersion, PurchaseRevision string
	TotalTokens                         int64
	Scope                               uuid.UUID
	AttemptID                           uuid.UUID
	FreezeID                            uuid.UUID
	ChannelID                           uuid.UUID
	ProviderRequestID                   string
	Status                              string
	FinishReason                        string
	ErrorCode                           string
	UsageSource                         string
	Usage                               domain.Usage
	RawUsageJSON                        []byte
}

// AgentDispatchSettleResult is the authoritative Go settlement outcome.
type AgentDispatchSettleResult struct {
	SettlementStatus string
	ReceiptID        uuid.UUID
}

// ResolveAgentDispatchPlan binds the same request, wallet, price snapshot and
// attempt as an SDK call. Replaying a plan is never a second permission to send.
func (s *Store) ResolveAgentDispatchPlan(ctx context.Context, in AgentDispatchPlanInput) (AgentDispatchPlan, error) {
	var out AgentDispatchPlan
	if s == nil || s.db == nil {
		return out, domain.ErrUnavailable
	}
	_, hashErr := hex.DecodeString(in.InputHash)
	if in.Actor == uuid.Nil || in.Actor != s.actor.ID || in.Scope == uuid.Nil || in.DispatchID == uuid.Nil ||
		in.IdempotencyKey == "" || len(in.IdempotencyKey) > 160 || len(in.InputHash) != 64 || hashErr != nil || in.ModelKey == "" ||
		(in.Capability != "" && in.Capability != "text") || in.InputBytes < 0 || in.InputBytes > 1<<20 || in.MaxOutputTokens < 0 {
		return out, domain.ErrInvalid
	}
	m, err := agentTextModel(s.db.WithContext(ctx), in.ModelKey, in.ModelRelease, in.ProtocolVersion == 2)
	if err != nil {
		return out, err
	}
	if in.HasMedia || in.Tools && !m.SupportsPiTools() || in.Stream && !m.Stream {
		return out, domain.ErrUnavailable
	}
	bound := m.MaxInput
	if in.InputBytes > 0 {
		bound = in.InputBytes + 1024
	}
	output := m.MaxOutput
	if in.MaxOutputTokens > 0 {
		output = min(output, in.MaxOutputTokens)
	}
	c := domain.Call{ID: in.DispatchID, Actor: in.Actor, Scope: in.Scope, Project: in.Project, Run: in.Run, Origin: agentGatewayOrigin,
		Key: in.IdempotencyKey, Hash: in.InputHash, Model: m, Stream: in.Stream, Deadline: time.Now().UTC().Add(m.DispatchWindow())}
	c, err = application.PriceTextCall(c, bound, output)
	if err != nil {
		return out, err
	}
	c.TextQuote.UsesTools = in.Tools
	if in.ProtocolVersion == 2 {
		if m.Release == nil {
			return out, domain.ErrUnavailable
		}
		return s.reserveGatewayPlan(ctx, c, output)
	}
	if in.ProtocolVersion != 0 && in.ProtocolVersion != 1 {
		return out, domain.ErrInvalid
	}
	d, err := s.admitPrepared(ctx, c)
	if err != nil {
		return out, err
	}
	if !d.Send {
		return out, domain.ErrConflict
	}
	out = AgentDispatchPlan{FreezeID: c.ID, Model: m, DeadlineMS: time.Until(c.Deadline).Milliseconds(), MaxOutputTokens: output,
		Candidates: []AgentDispatchCandidate{{Attempt: d.Attempt, Route: d.Route, Concurrency: d.Route.MaxConcurrency, RequestsPerMin: d.Route.RPMLimit}}}
	return out, nil
}

// AgentTextModel resolves a pinned release without falling through to a
// same-name legacy model when the publication has stopped serving.
func AgentTextModel(tx *gorm.DB, name string, release uuid.UUID) (domain.Model, error) {
	return agentTextModel(tx, name, release, false)
}

func agentTextModel(tx *gorm.DB, name string, release uuid.UUID, deferred bool) (domain.Model, error) {
	m, claimed, err := publishedModel(tx, name)
	if deferred && claimed && errors.Is(err, domain.ErrUnavailable) {
		var live struct{ ID uuid.UUID }
		q := tx.Table("ai.logical_model AS m").Select("m.current_release_id AS id").
			Where("m.code=? AND m.capability='chat' AND EXISTS (SELECT FROM ai.gateway_policy p WHERE p.release_id=m.current_release_id)", name).Scan(&live)
		if q.Error != nil {
			return m, q.Error
		}
		if q.RowsAffected == 1 && live.ID != uuid.Nil {
			m, _, err = loadPlan(tx, live.ID, planPoolPreview)
		}
	}
	if err != nil {
		return domain.Model{}, err
	}
	if claimed {
		if m.Protocol != "chat" || release != uuid.Nil && m.Release.ID != release {
			return domain.Model{}, domain.ErrUnavailable
		}
		return m, nil
	}
	var rows []struct{ Document platformdb.JSONB }
	q := tx.Table("ai.model_current").
		Select("document").
		Where("name = ? AND enabled AND document->>'protocol' IN ?", name, []string{"chat", "responses", "messages"})
	if release != uuid.Nil {
		q = q.Where("id = ?", release)
	}
	if err := q.Order("id").Limit(2).Scan(&rows).Error; err != nil {
		return m, err
	}
	if len(rows) != 1 || json.Unmarshal(rows[0].Document, &m) != nil || m.Validate() != nil {
		return domain.Model{}, domain.ErrUnavailable
	}
	return m, nil
}

// Agent may report late after an RPC timeout. The immutable Go attempt owns
// the credential, approved counters and purchase rates even after rotation.
type agentAttempt struct {
	Lease, Member, Purchase             uuid.UUID
	Org                                 uuid.UUID
	Scope, Actor, Project, Run, Attempt uuid.UUID
	State, AttemptState, InputHash      string
	Model, Route                        platformdb.JSONB
	InputBound, OutputLimit             int64
	UsesTools                           bool
	StartedAt                           time.Time
	ReceivedAt                          time.Time
	BillingEnd                          string
}

func (s *Store) originalAgentDispatch(ctx context.Context, in AgentDispatchSettleInput) (application.Dispatch, agentAttempt, error) {
	var d application.Dispatch
	var row agentAttempt
	q := s.db.WithContext(ctx).Table("ai.request AS r").
		Select(`q.org_id AS org, r.scope_id AS scope, r.actor_id AS actor, r.project_id AS project, r.run_id AS run,
			a.lease_id AS lease, a.execution_release_id AS member, l.purchase_version_id AS purchase,
			r.input_hash, r.state, r.contract AS model, a.id AS attempt, a.state AS attempt_state, a.contract AS route,
			a.started_at, COALESCE(a.received_at, clock_timestamp()) AS received_at,
			a.receipt #>> '{usage,billing_received_at}' AS billing_end,
			q.input_bound, q.output_limit, q.uses_tools`).
		Joins("JOIN ai.attempt a ON a.request_id = r.id").
		Joins("LEFT JOIN ai.model_release l ON l.id=a.execution_release_id").
		Joins("JOIN ai.quote_snapshot q ON q.request_id = r.id").
		Where("r.id = ? AND r.origin = ?", in.FreezeID, agentGatewayOrigin).
		Order("a.number DESC").Limit(1).
		Scan(&row)
	if q.Error != nil {
		return d, row, q.Error
	}
	if q.RowsAffected != 1 || row.Scope != in.Scope || s.actor.ID != uuid.Nil && s.actor.ID != row.Actor ||
		in.DispatchID != uuid.Nil && (in.DispatchID != in.FreezeID || s.actor.OrgID != row.Org || in.Actor != row.Actor || in.Project != row.Project || in.Run != row.Run) {
		return d, row, domain.ErrForbidden
	}
	d.Call = domain.Call{ID: in.FreezeID, Scope: row.Scope, Actor: row.Actor, Project: row.Project, Run: row.Run, Hash: row.InputHash, Origin: agentGatewayOrigin}
	d.Attempt = row.Attempt
	if json.Unmarshal(row.Model, &d.Call.Model) != nil || json.Unmarshal(row.Route, &d.Route) != nil {
		return d, row, domain.ErrInvalid
	}
	if d.Call.Model.Release != nil && in.DispatchID == uuid.Nil {
		// A legacy in-process report without the technical dispatch
		// identity cannot close a reviewed request, even as not sent.
		return d, row, domain.ErrForbidden
	}
	d.Call.TextQuote.UsesTools = row.UsesTools
	if row.Lease != uuid.Nil {
		if in.ChannelID != d.Route.Supplier || in.RouteID != d.Route.ID.String() ||
			in.PurchaseVersionID != row.Purchase.String() || in.PurchaseRevision != strconv.FormatInt(d.Route.PurchaseVersion, 10) || in.AttemptID != d.Attempt ||
			in.CredentialVersion != d.Route.Credential.String()+":"+row.Member.String() {
			return d, row, domain.ErrConflict
		}
	} else if in.ChannelID != uuid.Nil && in.ChannelID != d.Route.ID ||
		in.PurchaseRevision != "" && in.ChannelID != uuid.Nil && in.PurchaseRevision != strconv.FormatInt(d.Route.PurchaseVersion, 10) ||
		in.CredentialVersion != "" && in.CredentialVersion != d.Route.Credential.String()+":"+d.Route.KeyID {
		return d, row, domain.ErrConflict
	}
	if d.Call.Model.Release != nil && in.AttemptID != uuid.Nil && in.AttemptID != d.Attempt {
		return d, row, domain.ErrConflict
	}
	return d, row, nil
}

// A provider error by itself never proves that no purchase was accepted.
// Legacy in-process reports predate the wire error code and have no dispatch ID.
func (in AgentDispatchSettleInput) provesNoSend() bool {
	if in.ProviderRequestID != "" || in.TotalTokens != 0 || in.Usage != (domain.Usage{}) || in.UsageSource != "" && in.UsageSource != "missing" {
		return false
	}
	if len(in.RawUsageJSON) > 0 {
		raw, err := domain.CanonicalJSON(in.RawUsageJSON)
		if err != nil || string(raw) != "{}" {
			return false
		}
	}
	switch in.ErrorCode {
	case "no_healthy_channel", VerifyGrantRelease:
		return in.ChannelID == uuid.Nil && in.AttemptID == uuid.Nil
	case "provider_connect_failed", "provider_auth_failed", "provider_quota_exhausted", "provider_rate_limited", "gateway_deadline_before_send", "gateway_circuit_open":
		return in.ChannelID != uuid.Nil && in.AttemptID != uuid.Nil
	case "":
		return in.DispatchID == uuid.Nil
	default:
		return false
	}
}

// SettleAgentDispatch translates a bridge outcome. The normal receipt and
// settlement transactions own idempotency, recovery and all account writes.
func (s *Store) SettleAgentDispatch(ctx context.Context, in AgentDispatchSettleInput) (AgentDispatchSettleResult, error) {
	var out AgentDispatchSettleResult
	if s == nil || s.db == nil {
		return out, domain.ErrUnavailable
	}
	if in.Scope == uuid.Nil || in.FreezeID == uuid.Nil {
		return out, domain.ErrInvalid
	}
	if in.ErrorCode == VerifyGrantRelease {
		if in.Status != "failed_pre_send" || !in.provesNoSend() || in.DispatchID != in.FreezeID ||
			in.RouteID != "" || in.CredentialVersion != "" || in.PurchaseVersionID != "" ||
			(in.PurchaseRevision != "" && in.PurchaseRevision != "0") || in.FinishReason != "" {
			return out, domain.ErrInvalid
		}
		confirmed, err := s.resolveUnclaimedGrant(ctx, in.FreezeID, &in)
		if err != nil {
			return out, err
		}
		if !confirmed {
			return AgentDispatchSettleResult{SettlementStatus: "pending"}, nil
		}
		return AgentDispatchSettleResult{SettlementStatus: "released", ReceiptID: in.FreezeID}, nil
	}
	if in.Status == "failed_pre_send" && in.ErrorCode == "no_healthy_channel" && in.provesNoSend() {
		closed, err := s.resolveUnclaimedGrant(ctx, in.FreezeID, &in)
		if err != nil {
			return out, err
		}
		if closed {
			return AgentDispatchSettleResult{SettlementStatus: "released", ReceiptID: in.FreezeID}, nil
		}
	}
	d, row, err := s.originalAgentDispatch(ctx, in)
	if err != nil {
		return out, err
	}
	out.ReceiptID = in.FreezeID
	unknown := func() (AgentDispatchSettleResult, error) {
		if row.State == "settled" || row.State == "released" || row.AttemptState == "received" {
			return out, domain.ErrConflict
		}
		out.SettlementStatus = "reconciliation_required"
		return out, s.Unknown(ctx, in.FreezeID, d.Attempt)
	}
	if in.Status == "failed_pre_send" {
		if !in.provesNoSend() || d.Call.Model.Release != nil && in.AttemptID != uuid.Nil && in.AttemptID != d.Attempt {
			return unknown()
		}
		if row.State != "released" || row.AttemptState != "not_sent" {
			if _, err := s.ReleaseNotSent(ctx, d, nil); err != nil {
				return out, err
			}
		}
		out.SettlementStatus = "released"
		return out, nil
	}
	if in.Status != "succeeded" || in.UsageSource != "provider_usage" || in.ChannelID == uuid.Nil || in.AttemptID == uuid.Nil ||
		strings.TrimSpace(in.ProviderRequestID) == "" || len(in.ProviderRequestID) > 512 || in.Usage.Input > row.InputBound ||
		in.Usage.Output > row.OutputLimit || len(in.RawUsageJSON) > 64<<10 {
		return unknown()
	}
	// The attempt started on the database clock. Use the same clock for
	// first delivery and preserve the original pricing interval on replay.
	received := row.ReceivedAt.UTC()
	if row.BillingEnd != "" {
		received, err = time.Parse(time.RFC3339Nano, row.BillingEnd)
		if err != nil {
			return out, domain.ErrInvalid
		}
	}
	// A retry is read back through JSONB, which reorders object keys. Keep
	// all numeric counters exact while deriving the same evidence fingerprint.
	if len(in.RawUsageJSON) > 0 {
		in.RawUsageJSON, err = domain.CanonicalJSON(in.RawUsageJSON)
		if err != nil || len(in.RawUsageJSON) == 0 || in.RawUsageJSON[0] != '{' {
			return unknown()
		}
	}
	receipt, err := application.MeterTextReceipt(d, application.TextEvidence{Usage: in.Usage, Total: in.TotalTokens, ProviderID: in.ProviderRequestID,
		DispatchID: in.FreezeID.String(), AttemptID: in.AttemptID.String(), Finish: in.FinishReason, Raw: in.RawUsageJSON, Started: row.StartedAt, Received: received})
	if err != nil {
		return unknown()
	}
	receipt.AgentDispatchID = in.FreezeID.String()
	receipt.AgentAttemptID = in.AttemptID.String()
	// No generated content or provider secrets are copied into the Go ledger.
	receipt.Body = mustJSON(map[string]string{"finish_reason": in.FinishReason, "usage_digest": domain.Digest(in.RawUsageJSON)})
	if err := s.SaveReceipt(ctx, in.FreezeID, d.Attempt, receipt); err != nil {
		if errors.Is(err, domain.ErrUnknown) {
			return unknown()
		}
		return out, err
	}
	record, err := s.Settle(ctx, in.FreezeID)
	if err != nil {
		return out, err
	}
	out.SettlementStatus = record.State
	return out, nil
}

// IsGatewayFundsError helps adapters map domain.ErrFunds/ErrBudget consistently.
func IsGatewayFundsError(err error) bool {
	return errors.Is(err, domain.ErrFunds) || errors.Is(err, domain.ErrBudget)
}
