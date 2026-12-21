package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// TextPublication only references immutable reviews. No caller-supplied rate,
// endpoint, key material or claim of verification crosses this boundary.
type TextPublication struct {
	ModelID           uuid.UUID `json:"model_id" binding:"required"`
	PreviousID        uuid.UUID `json:"previous_id,omitempty"`
	VerificationID    uuid.UUID `json:"verification_id" binding:"required"`
	SaleVersionID     uuid.UUID `json:"sale_version_id" binding:"required"`
	PurchaseVersionID uuid.UUID `json:"purchase_version_id" binding:"required"`
}

// PublishTextRelease switches the pointer conditionally. Failed compilation of
// the production plan rolls back both the release and the pointer.
func (s *Store) PublishTextRelease(ctx context.Context, in TextPublication) (uuid.UUID, error) {
	if in.ModelID == uuid.Nil || in.VerificationID == uuid.Nil || in.SaleVersionID == uuid.Nil || in.PurchaseVersionID == uuid.Nil {
		return uuid.Nil, domain.ErrInvalid
	}
	id := uuid.New()
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		var row struct {
			Code             string
			CurrentReleaseID uuid.UUID
		}
		q := tx.Raw(`SELECT code,current_release_id FROM ai.logical_model WHERE id=? AND capability='chat'
 AND archived_at IS NULL AND enabled FOR UPDATE`, in.ModelID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		if row.CurrentReleaseID != in.PreviousID {
			return domain.ErrConflict
		}
		q = tx.Exec(`INSERT INTO ai.model_release(id,model_id,revision_id,mode_spec_id,sale_version_id,
 verification_id,purchase_version_id,route_id,credential_id,quota_group,supersedes_id,published_by)
 SELECT ?,r.logical_model_id,r.id,s.id,sale.id,v.id,purchase.id,v.route_id,v.credential_id,v.quota_group,?,?
 FROM ai.route_verification v JOIN ai.mode_spec s ON s.id=v.mode_spec_id
 JOIN ai.logical_model_revision r ON r.id=s.revision_id
 JOIN ai.tariff_version sale ON sale.mode_spec_id=s.id AND sale.id=?
 JOIN ai.tariff_version purchase ON purchase.verification_id=v.id AND purchase.id=?
 WHERE v.id=? AND r.logical_model_id=?`, id, nullable(in.PreviousID), s.actor.ID, in.SaleVersionID, in.PurchaseVersionID, in.VerificationID, in.ModelID)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrUnavailable
		}
		if err := tx.Exec("UPDATE ai.logical_model SET current_release_id=?,updated_at=clock_timestamp() WHERE id=?", id, in.ModelID).Error; err != nil {
			return err
		}
		_, _, err := loadTextPlan(tx, id, planPublish)
		return err
	})
	if err != nil {
		return uuid.Nil, err
	}
	return id, nil
}

type planUse uint8

const (
	planPreview planUse = iota
	planPublish
	planAdmission
)

// PreviewTextRelease uses the same availability check as admission without
// reading credential ciphertext, taking locks or reserving a wallet.
func PreviewTextRelease(ctx context.Context, db *gorm.DB, id uuid.UUID) (domain.Model, domain.Route, error) {
	return loadTextPlan(db.WithContext(ctx), id, planPreview)
}

// loadTextPlan is shared by publication, discovery, quote and admission.
// Publication and admission lock eligibility. Only admission needs ciphertext.
// The first driver has one verified route per release. Agent owns its lease.
func loadTextPlan(tx *gorm.DB, id uuid.UUID, use planUse) (domain.Model, domain.Route, error) {
	var m domain.Model
	var route domain.Route
	var row struct {
		Limits                                                                                                      domain.ChatLimits `gorm:"embedded"`
		ModelID, ModeSpecID, SaleVersionID, PurchaseVersionID, RouteID, ChannelID, CredentialID, UpstreamRevisionID uuid.UUID
		Code, BaseURL, UpstreamID, ResponseModel, QuotaGroup, KeyID                                                 string
		MaxInputTokens, MaxOutputTokens, ContextTokens                                                              int64
		SupportsStream                                                                                              bool
		MaxConcurrency, RPM                                                                                         int32
		Priority                                                                                                    int
		ValidUntil                                                                                                  time.Time
		Ciphertext                                                                                                  []byte
	}
	until := time.Now().Add(m.DispatchWindow())
	query := `SELECT l.model_id,l.mode_spec_id,l.sale_version_id,l.purchase_version_id,l.route_id,
 v.channel_id,v.credential_id,v.base_url,v.upstream_id,u.response_model,v.quota_group,m.code,c.key_id,
 c.max_concurrency,c.rpm_limit AS rpm,r.priority,s.max_input_tokens,s.max_output_tokens,s.supports_stream,
 least(v.expires_at,u.retire_at) AS valid_until,p.context_tokens,p.upstream_revision_id,p.temperature_min,p.temperature_max,p.top_p_min,p.top_p_max,p.max_stop_sequences`
	if use == planAdmission {
		query += ",c.ciphertext"
	}
	query += ` FROM ai.model_release l
 JOIN ai.logical_model m ON m.id=l.model_id AND m.current_release_id=l.id AND m.active_revision_id=l.revision_id AND m.enabled AND m.archived_at IS NULL
 JOIN ai.mode_spec s ON s.id=l.mode_spec_id
 JOIN catalog.text_profile p ON p.upstream_revision_id=s.upstream_revision_id
 JOIN catalog.upstream_revision u ON u.id=p.upstream_revision_id
 JOIN catalog.upstream_model upstream ON upstream.id=u.upstream_model_id
 JOIN ai.route_verification v ON v.id=l.verification_id
 JOIN ai.logical_model_route r ON r.id=l.route_id AND r.revision_id=l.revision_id AND r.enabled AND NOT r.upstream_delisted
 JOIN ai.channel ch ON ch.id=r.channel_id AND ch.id=v.channel_id AND ch.enabled AND ch.deleted_at IS NULL
 JOIN ai.channel_credential c ON c.id=l.credential_id AND c.channel_id=ch.id AND c.state='active'
 WHERE l.id=? AND m.capability='chat' AND s.driver_version=?
 AND upstream.provider='openai' AND upstream.protocol='openai_chat' AND upstream.region='global'
 AND ch.api_format='openai' AND upstream.base_url=v.base_url AND ch.headers_json='{}' AND ch.base_url=v.base_url AND v.base_url='https://api.openai.com/v1'
 AND r.protocol=upstream.protocol AND r.upstream_model_id=upstream.upstream_id AND v.upstream_id=r.upstream_model_id
 AND NOT (ch.retired_models_json @> jsonb_build_array(v.upstream_id))
 AND c.key_fingerprint=v.key_fingerprint AND coalesce(nullif(c.quota_group,''),c.id::text)=v.quota_group
 AND s.max_input_tokens<=p.context_tokens AND s.max_output_tokens<=p.max_output_tokens
 AND (NOT s.supports_stream OR p.supports_stream)
 AND v.verified_at<=clock_timestamp() AND v.expires_at>? AND (u.retire_at IS NULL OR u.retire_at>?)`
	if use != planPreview {
		query += " FOR SHARE OF m,r,ch,c"
	}
	q := tx.Raw(query, id, domain.OpenAIChatTextV1, until, until).Scan(&row)
	if q.Error != nil {
		return m, route, q.Error
	}
	if q.RowsAffected != 1 {
		return m, route, domain.ErrUnavailable
	}
	sale, purchase, err := readTextPrices(tx, row.UpstreamRevisionID, row.SaleVersionID, row.PurchaseVersionID, until)
	if err != nil {
		return m, route, err
	}
	for _, price := range []textPrice{sale, purchase} {
		if price.until.Before(row.ValidUntil) {
			row.ValidUntil = price.until
		}
	}
	m = domain.Model{ID: row.ModelID, Name: row.Code, Protocol: "chat", Capability: "text.generate",
		Stream: row.SupportsStream, MaxInput: row.MaxInputTokens, MaxOutput: row.MaxOutputTokens, Price: sale.price, SaleVersion: sale.version,
		Release: &domain.TextRelease{Limits: row.Limits, Driver: domain.OpenAIChatTextV1, ID: id, ModeSpecID: row.ModeSpecID, SaleVersionID: row.SaleVersionID, PurchaseVersionID: row.PurchaseVersionID, ContextTokens: row.ContextTokens, ResponseModel: row.ResponseModel, ValidUntil: row.ValidUntil.UTC()}}
	if err := m.Validate(); err != nil {
		return m, route, domain.ErrUnavailable
	}
	m.PurchaseCap, err = application.PurchaseBound(m, purchase.price)
	if err != nil || m.PurchaseCap <= 0 {
		return m, route, domain.ErrUnavailable
	}
	route = domain.Route{ID: row.RouteID, ModelID: row.ModelID, Supplier: row.ChannelID, Credential: row.CredentialID,
		Group: row.QuotaGroup, BaseURL: row.BaseURL, UpstreamModel: row.UpstreamID, Protocol: m.Protocol, Priority: row.Priority,
		Purchase: purchase.price, PurchaseVersion: purchase.version, KeyID: row.KeyID, Ciphertext: row.Ciphertext, MaxConcurrency: row.MaxConcurrency, RPMLimit: row.RPM}
	return m, route, nil
}

type textPrice struct {
	price   domain.Price
	version int64
	until   time.Time
}

// Convert the three required flat-band rows into the existing exact-rational
// price engine. The driver has no cache-write meter; such usage is rejected.
func readTextPrices(tx *gorm.DB, revision, sale, purchase uuid.UUID, until time.Time) (textPrice, textPrice, error) {
	var rows []struct {
		ID                                                        uuid.UUID
		ValidUntil                                                time.Time
		VersionNo                                                 int64
		Currency, FX, Multiplier, Discount, Input, Cached, Output string
	}
	q := tx.Raw(`SELECT t.id,t.version_no,t.valid_until,t.currency,t.fx::text,t.multiplier::text,t.discount::text,
 i.rate::text AS input,h.rate::text AS cached,o.rate::text AS output
 FROM ai.tariff_version t JOIN catalog.reference_tariff ref ON ref.id=t.reference_id
 JOIN ai.tariff_item i ON i.tariff_version_id=t.id AND i.metric='input'
 JOIN ai.tariff_item h ON h.tariff_version_id=t.id AND h.metric='cached_input'
 JOIN ai.tariff_item o ON o.tariff_version_id=t.id AND o.metric='output'
 WHERE t.id IN (?,?) AND ref.upstream_revision_id=? AND ref.service_tier='standard'
 AND (t.side='sale' OR t.currency=ref.currency)
 AND t.valid_from<=clock_timestamp() AND t.valid_until>?`, sale, purchase, revision, until).Scan(&rows)
	if q.Error != nil {
		return textPrice{}, textPrice{}, q.Error
	}
	if len(rows) != 2 {
		return textPrice{}, textPrice{}, domain.ErrUnavailable
	}
	prices := make(map[uuid.UUID]textPrice, 2)
	for _, r := range rows {
		rates := domain.TextRates{Input: r.Input, CacheRead: r.Cached, CacheWrite: "0", Output: r.Output}
		price := domain.Price{Currency: r.Currency, FX: r.FX, Multiplier: r.Multiplier, Discount: r.Discount,
			TextTariff: &domain.TextTariff{Tiers: []domain.TextTier{{TextRates: rates}}}}
		if price.Validate() != nil {
			return textPrice{}, textPrice{}, domain.ErrUnavailable
		}
		prices[r.ID] = textPrice{price: price, version: r.VersionNo, until: r.ValidUntil}
	}
	return prices[sale], prices[purchase], nil
}

func textReleaseID(model domain.Model) any {
	if model.Release == nil {
		return nil
	}
	return model.Release.ID
}

func reviewedTextRoute(tx *gorm.DB, call domain.Call, use planUse) (domain.Route, error) {
	m, route, err := loadTextPlan(tx, call.Model.Release.ID, use)
	if err != nil {
		return domain.Route{}, err
	}
	if string(mustJSON(m)) != string(mustJSON(call.Model)) || call.Deadline.After(time.Now().Add(m.DispatchWindow())) {
		return domain.Route{}, domain.ErrConflict
	}
	return route, nil
}

func saveTextQuote(tx *gorm.DB, call domain.Call) error {
	q := call.TextQuote
	return tx.Exec(`INSERT INTO ai.quote_snapshot(request_id,release_id,max_credits,input_bound,output_limit,estimated_micros)
 VALUES (?,?,?,?,?,?)`, call.ID, call.Model.Release.ID, call.Limit, q.InputBound, q.OutputLimit, q.EstimatedMicros).Error
}

func textUsageEvidence(tx *gorm.DB, request, attempt uuid.UUID, m domain.Model, receipt domain.Receipt, digest string) error {
	var quote domain.TextQuote
	q := tx.Raw("SELECT input_bound,output_limit,estimated_micros FROM ai.quote_snapshot WHERE request_id=?", request).Scan(&quote)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || receipt.PurchaseEstimated || receipt.PurchasePending || receipt.Pending || receipt.UpstreamID == "" ||
		receipt.PurchaseMicros <= 0 || m.CheckTextUsage(receipt.Usage, quote) != nil {
		return domain.ErrUnknown
	}
	// Quantities are disjoint. Numeric multiplication keeps all fractional
	// micro-units until the existing wallet rounds the aggregate once.
	units := receipt.Usage.TextUnits()
	rows := tx.Exec(`WITH facts AS (
 INSERT INTO ai.usage_fact(attempt_id,metric,quantity,receipt_id,evidence_hash)
 SELECT ?,metric,quantity,?,? FROM (VALUES ('input',?::bigint),('cached_input',?::bigint),('output',?::bigint)) AS data(metric,quantity)
 RETURNING attempt_id,metric,quantity)
 INSERT INTO ai.charge_line(attempt_id,metric,side,tariff_version_id,raw_amount)
 SELECT f.attempt_id,f.metric,v.side,v.id,f.quantity*i.rate*0.000001
 FROM facts f JOIN ai.tariff_item i ON i.metric=f.metric JOIN ai.tariff_version v ON v.id=i.tariff_version_id
 WHERE v.id IN (?,?)`, attempt, receipt.UpstreamID, digest, units.Input, units.CacheRead, units.Output,
		m.Release.SaleVersionID, m.Release.PurchaseVersionID)
	if rows.Error != nil {
		return rows.Error
	}
	if rows.RowsAffected != 6 {
		return domain.ErrUnknown
	}
	return nil
}

// A grant authorizes bounded native SDK calls without a separate estimate.
// Once a quote exists for this key, its identity, expiry and price are binding.
func checkTextConfirmation(tx *gorm.DB, call domain.Call) error {
	var matches bool
	q := tx.Raw(`SELECT id=? AND actor_id=? AND input_hash=? AND expires_at>clock_timestamp()
 AND contract->'Model'=?::jsonb FROM ai.quote WHERE scope_id=? AND idempotency_key=?`,
		call.ID, call.Actor, call.Hash, string(mustJSON(call.Model)), call.Scope, call.Key).Scan(&matches)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 0 && !matches {
		return domain.ErrConflict
	}
	return nil
}
