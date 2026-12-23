package postgres

import (
	"bytes"
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// ModelPublication only references immutable reviews. No caller-supplied rate,
// endpoint, key material or claim of verification crosses this boundary.
type ModelPublication struct {
	ModelID           uuid.UUID `json:"model_id" binding:"required"`
	PreviousID        uuid.UUID `json:"previous_id,omitempty"`
	VerificationID    uuid.UUID `json:"verification_id" binding:"required"`
	SaleVersionID     uuid.UUID `json:"sale_version_id" binding:"required"`
	PurchaseVersionID uuid.UUID `json:"purchase_version_id" binding:"required"`
}

// PublishTextRelease preserves the text-only administration endpoint.
func (s *Store) PublishTextRelease(ctx context.Context, in ModelPublication) (uuid.UUID, error) {
	return s.publishModelRelease(ctx, in, []string{"chat"})
}

// PublishModelRelease verifies a complete executable contract before replacing
// the current pointer. Reviews, routes and prices are never supplied inline.
func (s *Store) PublishModelRelease(ctx context.Context, in ModelPublication) (uuid.UUID, error) {
	return s.publishModelRelease(ctx, in, []string{"chat", "image", "video"})
}

func (s *Store) publishModelRelease(ctx context.Context, in ModelPublication, capabilities []string) (uuid.UUID, error) {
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
		q := tx.Raw(`SELECT code,current_release_id FROM ai.logical_model WHERE id=? AND capability IN ?
 AND archived_at IS NULL AND enabled FOR UPDATE`, in.ModelID, capabilities).Scan(&row)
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
		_, _, err := loadPlan(tx, id, planPublish)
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

// PreviewRelease uses the same availability check as admission without
// reading credential ciphertext, taking locks or reserving a wallet.
func PreviewRelease(ctx context.Context, db *gorm.DB, id uuid.UUID) (domain.Model, domain.Route, error) {
	return loadPlan(db.WithContext(ctx), id, planPreview)
}

// loadPlan is shared by publication, discovery, quote and admission.
// Publication and admission lock eligibility. Only admission needs ciphertext.
// The first driver has one verified route per release. Agent owns its lease.
func loadPlan(tx *gorm.DB, id uuid.UUID, use planUse) (domain.Model, domain.Route, error) {
	var m domain.Model
	var route domain.Route
	var row struct {
		MaxSupplementCredits                                                                                        int64
		Mode, DriverVersion                                                                                         string
		ApprovedModes                                                                                               []byte
		Limits                                                                                                      domain.ChatLimits `gorm:"embedded"`
		ModelID, ModeSpecID, SaleVersionID, PurchaseVersionID, RouteID, ChannelID, CredentialID, UpstreamRevisionID uuid.UUID
		Code, BaseURL, UpstreamID, ResponseModel, QuotaGroup, KeyID                                                 string
		MaxInputTokens, MaxOutputTokens, ContextTokens                                                              int64
		SupportsStream, SupportsPiTools                                                                             bool
		MaxConcurrency, RPM                                                                                         int32
		Priority                                                                                                    int
		ValidUntil                                                                                                  time.Time
		Ciphertext                                                                                                  []byte
	}
	until := time.Now().Add(m.DispatchWindow())
	query := `SELECT l.model_id,l.mode_spec_id,l.sale_version_id,l.purchase_version_id,l.route_id,
 s.mode,s.driver_version,s.max_supplement_credits,to_jsonb(s.approved_modes) AS approved_modes,v.channel_id,v.credential_id,v.base_url,v.upstream_id,u.response_model,v.quota_group,m.code,c.key_id,
 c.max_concurrency,c.rpm_limit AS rpm,r.priority,s.max_input_tokens,s.max_output_tokens,s.supports_stream,s.supports_pi_tools,
 least(v.expires_at,u.retire_at) AS valid_until,p.context_tokens,s.upstream_revision_id,p.temperature_min,p.temperature_max,p.top_p_min,p.top_p_max,p.max_stop_sequences`
	if use == planAdmission {
		query += ",c.ciphertext"
	}
	query += ` FROM ai.model_release l
 JOIN ai.logical_model m ON m.id=l.model_id AND m.current_release_id=l.id AND m.active_revision_id=l.revision_id AND m.enabled AND m.archived_at IS NULL
 JOIN ai.mode_spec s ON s.id=l.mode_spec_id
 LEFT JOIN catalog.text_profile p ON p.upstream_revision_id=s.upstream_revision_id
 JOIN catalog.upstream_revision u ON u.id=s.upstream_revision_id
 JOIN catalog.upstream_model upstream ON upstream.id=u.upstream_model_id
 JOIN ai.route_verification v ON v.id=l.verification_id
 JOIN ai.logical_model_route r ON r.id=l.route_id AND r.revision_id=l.revision_id AND r.enabled AND NOT r.upstream_delisted
 JOIN ai.channel ch ON ch.id=r.channel_id AND ch.id=v.channel_id AND ch.enabled AND ch.deleted_at IS NULL
 JOIN ai.channel_credential c ON c.id=l.credential_id AND c.channel_id=ch.id AND c.state='active'
 WHERE l.id=? AND m.capability=s.mode
 AND upstream.base_url=v.base_url AND ch.headers_json='{}' AND ch.base_url=v.base_url
 AND ((s.mode='chat' AND upstream.protocol='openai_chat' AND ch.api_format='openai'
    AND ((s.driver_version=? AND upstream.provider='openai' AND upstream.region='global' AND v.base_url='https://api.openai.com/v1')
      OR (s.driver_version=? AND ch.preset_id='deepseek' AND upstream.provider=ch.preset_id AND upstream.region='cn'
        AND v.base_url='https://api.deepseek.com/v1' AND NOT s.supports_pi_tools))
    AND s.max_input_tokens<=p.context_tokens AND s.max_output_tokens<=p.max_output_tokens
    AND (NOT s.supports_stream OR p.supports_stream) AND (NOT s.supports_pi_tools OR p.supports_tools))
 OR (s.mode='image' AND s.driver_version='image_tokens_v1' AND upstream.provider='openai'
    AND upstream.protocol='openai_image' AND upstream.region='global' AND NOT upstream.is_alias
    AND u.response_model=v.upstream_id AND ch.api_format='openai' AND ch.preset_id='openai'
    AND v.base_url='https://api.openai.com/v1')
 OR (s.mode IN ('image','video') AND upstream.provider='volcengine_ark'
    AND upstream.protocol='ark_'||s.mode AND upstream.region='cn-beijing' AND NOT upstream.is_alias
    AND u.response_model=v.upstream_id AND ch.api_format='volcengine_ark'
    AND v.base_url='https://ark.cn-beijing.volces.com/api/v3'))
 AND r.protocol=upstream.protocol AND r.upstream_model_id=upstream.upstream_id AND v.upstream_id=r.upstream_model_id
 AND NOT (ch.retired_models_json @> jsonb_build_array(v.upstream_id))
 AND c.key_fingerprint=v.key_fingerprint AND coalesce(nullif(c.quota_group,''),c.id::text)=v.quota_group
 AND v.verified_at<=clock_timestamp() AND v.expires_at>? AND (u.retire_at IS NULL OR u.retire_at>?)`
	if use != planPreview {
		query += " FOR SHARE OF m,r,ch,c"
	}
	q := tx.Raw(query, id, domain.OpenAIChatTextV1, domain.DeepSeekChatTextV1, until, until).Scan(&row)
	if q.Error != nil {
		return m, route, q.Error
	}
	if q.RowsAffected != 1 {
		return m, route, domain.ErrUnavailable
	}
	release := &domain.ModelRelease{ID: id, Driver: row.DriverVersion, MaxSupplementCredits: row.MaxSupplementCredits, PiTools: row.SupportsPiTools, Limits: row.Limits, ModeSpecID: row.ModeSpecID, SaleVersionID: row.SaleVersionID, PurchaseVersionID: row.PurchaseVersionID, ContextTokens: row.ContextTokens, ResponseModel: row.ResponseModel, ValidUntil: row.ValidUntil.UTC()}
	route = domain.Route{ID: row.RouteID, ModelID: row.ModelID, Supplier: row.ChannelID, Credential: row.CredentialID,
		Group: row.QuotaGroup, BaseURL: row.BaseURL, UpstreamModel: row.UpstreamID, Priority: row.Priority,
		KeyID: row.KeyID, Ciphertext: row.Ciphertext, MaxConcurrency: row.MaxConcurrency, RPMLimit: row.RPM}
	var sale, purchase releasePrice
	var err error
	if row.Mode == "chat" {
		sale, purchase, err = readTextPrices(tx, row.DriverVersion, row.UpstreamRevisionID, row.SaleVersionID, row.PurchaseVersionID, until)
		m = domain.Model{Protocol: "chat", Capability: "text.generate", Stream: row.SupportsStream, MaxInput: row.MaxInputTokens, MaxOutput: row.MaxOutputTokens}
	} else {
		m, route.DriverConfig, sale, purchase, err = readMediaContract(tx, row.UpstreamRevisionID, release, row.Mode, row.ApprovedModes, route, until)
	}
	if err != nil {
		return domain.Model{}, domain.Route{}, err
	}
	for _, price := range []releasePrice{sale, purchase} {
		if price.until.Before(release.ValidUntil) {
			release.ValidUntil = price.until.UTC()
		}
	}
	m.ID, m.Name, m.Release, m.Price, m.SaleVersion = row.ModelID, row.Code, release, sale.price, sale.version
	route.Protocol, route.Purchase, route.PurchaseVersion = m.Protocol, purchase.price, purchase.version
	m.PurchaseCap, err = application.PurchaseBound(m, route.Purchase)
	if err != nil || m.PurchaseCap <= 0 || m.Validate() != nil {
		return domain.Model{}, domain.Route{}, domain.ErrUnavailable
	}
	return m, route, nil
}

func modelReleaseID(model domain.Model) any {
	if model.Release == nil {
		return nil
	}
	return model.Release.ID
}

func reviewedRoute(tx *gorm.DB, call domain.Call, use planUse) (domain.Route, error) {
	m, route, err := loadPlan(tx, call.Model.Release.ID, use)
	if err != nil {
		return domain.Route{}, err
	}
	actual, e1 := domain.CanonicalJSON(mustJSON(m))
	expected, e2 := domain.CanonicalJSON(mustJSON(call.Model))
	if e1 != nil || e2 != nil || !bytes.Equal(actual, expected) || call.Deadline.After(time.Now().Add(m.DispatchWindow())) {
		return domain.Route{}, domain.ErrConflict
	}
	return route, nil
}
