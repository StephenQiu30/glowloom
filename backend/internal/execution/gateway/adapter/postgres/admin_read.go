package postgres

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// Configuration returns reviewed metadata and unresolved identities, never keys or private prompts.
func (s *Store) Configuration(ctx context.Context) (map[string]any, error) {
	out := map[string]any{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var models []currentModelRow
		if err := tx.Model(&currentModelRow{}).
			Select("document", "enabled", "draft").
			Where("document->>'protocol' <> ?", "local").
			Order("name, id").Limit(500).
			Scan(&models).Error; err != nil {
			return err
		}
		products := []map[string]any{}
		for _, row := range models {
			var model domain.Model
			if json.Unmarshal(row.Document, &model) != nil {
				return domain.ErrInvalid
			}
			products = append(products, map[string]any{"model": model, "enabled": row.Enabled, "draft": row.Draft})
		}
		out["models"] = products
		var accounts []struct{ Document []byte }
		if err := tx.Raw(`SELECT jsonb_build_object('id',a.id,'name',a.name,'provider',a.provider,'base_url',a.base_url,'quota_group',a.quota_group,'credential_id',c.id,'state',c.state,
        'bindings',COALESCE((SELECT jsonb_agg(jsonb_build_object('key',b.preset_key,'state',
        CASE WHEN b.route_id IS NOT NULL AND (NOT r.enabled OR NOT m.enabled OR c.state<>'active') THEN 'inactive' ELSE b.state END,'route_id',b.route_id) ORDER BY b.preset_key)
        FROM ai.supplier_binding b LEFT JOIN ai.route r ON r.id=b.route_id LEFT JOIN ai.model m ON m.id=r.model_id WHERE b.account_id=a.id),'[]'::jsonb)) AS document
        FROM ai.supplier_account a JOIN ai.credential c ON c.id=a.credential_id ORDER BY a.name,a.id`).Scan(&accounts).Error; err != nil {
			return err
		}
		accountDocs := make([]json.RawMessage, 0, len(accounts))
		for _, row := range accounts {
			accountDocs = append(accountDocs, json.RawMessage(row.Document))
		}
		out["supplier_accounts"] = accountDocs
		presets, err := modelPresets(tx)
		if err != nil {
			return err
		}
		out["model_presets"] = presets
		out["key_endpoints"] = application.KeyEndpoints()
		grants, err := listCreditGrants(tx)
		if err != nil {
			return err
		}
		out["credit_grants"] = grants
		var candidateRows []struct {
			OnboardingSummary
			RouteDocument []byte
		}
		if err := tx.Raw(`SELECT id,model_id,state,document->'route'->>'upstream_model' AS upstream,
 document->>'scope_id' AS scope_id,document->'route' AS route_document FROM ai.onboarding WHERE deleted_at IS NULL
 ORDER BY created_at DESC,id LIMIT 100`).Scan(&candidateRows).Error; err != nil {
			return err
		}
		type candidateListing struct {
			OnboardingSummary
			ProviderKey string     `json:"provider_key,omitempty"`
			SupplierID  *uuid.UUID `json:"supplier_id,omitempty"`
			Group       string     `json:"group"`
		}
		candidates := make([]candidateListing, 0, len(candidateRows))
		for _, row := range candidateRows {
			var route domain.Route
			if json.Unmarshal(row.RouteDocument, &route) != nil {
				return domain.ErrInvalid
			}
			listing := candidateListing{OnboardingSummary: row.OnboardingSummary, ProviderKey: routeProviderKey(route), Group: route.Group}
			if route.Supplier != uuid.Nil {
				listing.SupplierID = &route.Supplier
			}
			candidates = append(candidates, listing)
		}
		out["onboarding"] = candidates
		var routes []struct {
			Document          []byte
			Enabled           bool
			PendingOnboarding bool
		}
		if err := tx.Raw(`SELECT r.document,r.enabled,
 COALESCE(o.state IN ('prepared','verifying','failed','stale'),false) AS pending_onboarding
 FROM ai.route_current r LEFT JOIN ai.onboarding o ON o.id=r.id
 WHERE r.deleted_at IS NULL AND r.document->>'protocol'<>'local'
 ORDER BY r.model_id,r.priority,r.id LIMIT 1000`).Scan(&routes).Error; err != nil {
			return err
		}
		supplies := []map[string]any{}
		for _, row := range routes {
			var route domain.Route
			if json.Unmarshal(row.Document, &route) != nil {
				return domain.ErrInvalid
			}
			supplies = append(supplies, map[string]any{
				"route": route, "enabled": row.Enabled, "provider_key": routeProviderKey(route),
				"pending_onboarding": row.PendingOnboarding,
			})
		}
		out["routes"] = supplies
		var credentials []struct {
			ID         uuid.UUID `json:"id"`
			SupplierID uuid.UUID `json:"supplier_id"`
			State      string    `json:"state"`
		}
		if err := tx.Table("ai.credential").
			Select("id", "supplier_id", "state").
			Where(clause.Neq{Column: "key_id", Value: "local-policy"}).
			Order("id").Limit(1000).
			Scan(&credentials).Error; err != nil {
			return err
		}
		out["credentials"] = credentials
		var quotas []struct {
			Name        string `json:"name"`
			Concurrency int    `json:"concurrency"`
			RPM         int    `json:"rpm" gorm:"column:requests_per_minute"`
		}
		if err := tx.Table("ai.quota").
			Select("name", "concurrency", "requests_per_minute").
			Where(clause.Neq{Column: "name", Value: "local/whisper"}).
			Order("name").Limit(1000).
			Scan(&quotas).Error; err != nil {
			return err
		}
		out["quotas"] = quotas
		var unknown []struct {
			RequestID   uuid.UUID `json:"request_id"`
			AttemptID   uuid.UUID `json:"attempt_id"`
			ScopeID     uuid.UUID `json:"scope_id"`
			State       string    `json:"state"`
			UpstreamID  string    `json:"upstream_id,omitempty"`
			TariffMeter string    `json:"tariff_meter,omitempty"`
			TimedTariff bool      `json:"timed_tariff,omitempty"`
		}
		if err := tx.Raw(`SELECT r.id AS request_id,a.id AS attempt_id,r.scope_id,r.state,
 COALESCE(a.receipt->>'upstream_id',p.task_id,'') AS upstream_id,
 COALESCE(r.contract#>>'{price,media_tariff,meter}','') AS tariff_meter,
 COALESCE(r.contract#>>'{price,text_tariff,schedule}',a.contract#>>'{purchase,text_tariff,schedule}','')<>'' AS timed_tariff
 FROM ai.request r JOIN ai.attempt a ON a.request_id=r.id
 LEFT JOIN ai.pending p ON p.request_id=r.id AND p.attempt_id=a.id
 WHERE (r.state='unknown' AND (a.state='unknown' OR (a.state='received' AND a.receipt->>'purchase_pending'='true')))
 OR (r.state='released' AND a.receipt->>'delivery_failed'='true' AND a.receipt->>'purchase_pending'='true'
     AND NOT EXISTS (SELECT 1 FROM ai.reconciliation c WHERE c.request_id=r.id))
 OR (r.state='settled' AND a.output_duration_evidence IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM ai.reconciliation e WHERE e.request_id=r.id))
 ORDER BY a.started_at LIMIT 100`).Scan(&unknown).Error; err != nil {
			return err
		}
		out["unknown"] = unknown
		return nil
	})
	return out, err
}

// routeProviderKey identifies a display logo from the route's actual adapter or direct endpoint.
func routeProviderKey(route domain.Route) string {
	endpoint, err := url.Parse(route.BaseURL)
	if err != nil || endpoint.Scheme != "https" || (endpoint.Port() != "" && endpoint.Port() != "443") {
		return ""
	}
	host := strings.ToLower(endpoint.Hostname())
	if len(route.DriverConfig) > 0 {
		var driver struct {
			AdapterKey string `json:"adapter_key"`
		}
		if json.Unmarshal(route.DriverConfig, &driver) != nil {
			return ""
		}
		// The OpenAI adapter also accepts self-hosted compatible endpoints.
		if driver.AdapterKey == "openai" && host != "api.openai.com" {
			return ""
		}
		return driver.AdapterKey
	}
	switch host {
	case "api.openai.com":
		return "openai"
	case "openrouter.ai":
		return "openrouter"
	case "ark.cn-beijing.volces.com":
		return "volcengine_ark"
	case "ark.ap-southeast.bytepluses.com":
		return "byteplus"
	case "api.deepseek.com":
		return "deepseek"
	case "ai-gateway.vercel.sh":
		return "vercel"
	default:
		return ""
	}
}

// SetBudget changes a project spending limit only when it still covers authoritative commitments.
func (s *Store) SetBudget(ctx context.Context, scope, project uuid.UUID, credits int64) error {
	if credits < 0 || scope == uuid.Nil || project == uuid.Nil {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, scope, uuid.Nil, true); err != nil {
			return err
		}
		var n int
		if err := tx.Raw("SELECT 1 FROM workspace.project WHERE id=? AND owner_scope_id=? AND NOT is_delete FOR SHARE", project, scope).Scan(&n).Error; err != nil {
			return err
		}
		if n != 1 {
			return domain.ErrForbidden
		}
		if err := tx.Exec("INSERT INTO ai.account(scope_id) VALUES(?) ON CONFLICT DO NOTHING", scope).Error; err != nil {
			return err
		}
		if err := tx.Exec("SELECT scope_id FROM ai.account WHERE scope_id=? FOR UPDATE", scope).Error; err != nil {
			return err
		}
		// The wallet lock serializes this first limit with admission and
		// settlement. Carry only live commitments into a new project budget.
		q := tx.Exec(`INSERT INTO ai.budget(scope_id,id,limit_credits,held)
			SELECT ?::uuid,?::uuid,?::bigint,committed FROM (
				SELECT coalesce(sum(h.amount),0)::bigint AS committed FROM ai.request r
				JOIN ai.hold h ON h.request_id=r.id
				WHERE r.scope_id=? AND r.project_id=? AND NOT h.closed
			) open_holds WHERE committed<=?
			ON CONFLICT(scope_id,id) DO UPDATE SET limit_credits=excluded.limit_credits
			WHERE ai.budget.held+ai.budget.spent<=excluded.limit_credits`, scope, project, credits, scope, project, credits)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrBudget
		}
		return nil
	})
}
