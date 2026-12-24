package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/pricevalidation"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// PublishPriceRuleWithAudit rechecks current rights and commits an immutable
// price, model revision, and safe audit in one transaction.
func (s *Store) publishPriceRuleWithAuditOnce(ctx context.Context, actor identityapp.Principal, price domain.PriceRuleVersion, expectedRevision int64, event identityapp.OutboxEvent) (domain.PriceRuleVersion, error) {
	validator, err := pricevalidation.NewValidator()
	if err != nil {
		return domain.PriceRuleVersion{}, fmt.Errorf("prepare price validation: %w", err)
	}
	if s == nil || s.db == nil || actor.ID == uuid.Nil || actor.OrgID == uuid.Nil ||
		price.Validate() != nil || price.ValidateProvenance() != nil || validator.Validate(price) != nil ||
		price.CreateBy != actor.ID || expectedRevision < 1 ||
		!validPriceRulePublishedAudit(actor.ID, actor.OrgID, price, expectedRevision, event) {
		return domain.PriceRuleVersion{}, application.ErrInvalidPublishPriceRule
	}
	var saved domain.PriceRuleVersion
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.requirePlatformAdmin(tx, actor); err != nil {
			return err
		}
		if err := appendPriceRuleInTx(tx, price, expectedRevision); err != nil {
			return err
		}
		result := tx.Create(&outboxInsertRow{
			ID:           event.ID,
			Topic:        event.Topic,
			PartitionKey: event.PartitionKey,
			Payload:      platformdb.JSONB(event.Payload),
		})
		if result.Error != nil {
			return fmt.Errorf("insert price audit event: %w", result.Error)
		}
		if err := requireOneRow(result, "insert price audit event"); err != nil {
			return err
		}
		var row struct {
			CreateTime time.Time
		}
		result = tx.Table("catalog.price_rule_version").
			Select("create_time").
			Where("id = ? AND model_profile_id = ? AND NOT is_delete", price.ID, price.ModelID).
			Scan(&row)
		if result.Error != nil {
			return fmt.Errorf("read published price rule: %w", result.Error)
		}
		if result.RowsAffected != 1 || row.CreateTime.IsZero() {
			return ErrPriceVersionConflict
		}
		saved = price
		saved.CreateTime = row.CreateTime
		return nil
	})
	if err != nil {
		return domain.PriceRuleVersion{}, fmt.Errorf("publish price rule transaction: %w", err)
	}
	return saved, nil
}

func appendPriceRuleInTx(tx *gorm.DB, price domain.PriceRuleVersion, expectedRevision int64) error {
	validator, err := pricevalidation.NewValidator()
	if err != nil {
		return err
	}
	if price.ValidateProvenance() != nil || price.ReviewedAt.After(time.Now()) || validator.Validate(price) != nil {
		return application.ErrInvalidPublishPriceRule
	}
	row, err := lockModelProfile(tx, price.ModelID)
	if err != nil {
		return err
	}
	if row.Revision != expectedRevision {
		return domain.ErrModelRevisionConflict
	}
	if row.CurrentVersionID == nil {
		return domain.ErrModelNotPublishable
	}
	var count int64
	if err := tx.Table("catalog.price_rule_version").
		Where("model_profile_id = ?", price.ModelID).
		Count(&count).Error; err != nil {
		return fmt.Errorf("count price versions: %w", err)
	}
	if int64(price.VersionNo) != count+1 {
		return ErrPriceVersionConflict
	}
	var coefficients struct {
		TimePricing  string                 `json:"time_pricing"`
		ByMode       map[string]json.Number `json:"by_mode"`
		ByResolution map[string]json.Number `json:"by_resolution"`
	}
	if err := json.Unmarshal(price.Rule, &coefficients); err != nil {
		return domain.ErrInvalidPriceRule
	}
	if coefficients.TimePricing != "" {
		var adapter string
		if err := tx.Table("catalog.provider").
			Select("adapter_key").
			Where("id = ? AND NOT is_delete", row.ProviderID).
			Scan(&adapter).Error; err != nil {
			return fmt.Errorf("check time pricing provider: %w", err)
		}
		if adapter != "deepseek" || row.Capability != "text.generate" {
			return domain.ErrInvalidPriceRule
		}
	}
	modeKeys := make([]string, 0, len(coefficients.ByMode))
	for mode := range coefficients.ByMode {
		modeKeys = append(modeKeys, mode)
	}
	resolutionKeys := make([]string, 0, len(coefficients.ByResolution))
	for resolution := range coefficients.ByResolution {
		resolutionKeys = append(resolutionKeys, resolution)
	}
	modesJSON, err := json.Marshal(modeKeys)
	if err != nil {
		return fmt.Errorf("encode price modes: %w", err)
	}
	resolutionsJSON, err := json.Marshal(resolutionKeys)
	if err != nil {
		return fmt.Errorf("encode price resolutions: %w", err)
	}
	var supported struct {
		ModesSupported       bool
		ResolutionsSupported bool
	}
	check := tx.Table("catalog.model_profile_version AS v").
		Select(`ARRAY(SELECT jsonb_array_elements_text(?::jsonb)) <@ v.modes AS modes_supported,
			ARRAY(SELECT jsonb_array_elements_text(?::jsonb)) <@
			  ARRAY(SELECT jsonb_array_elements_text(COALESCE(v.limits->'resolutions', '[]'::jsonb))
			        UNION SELECT jsonb_array_elements_text(field->'enum') FROM jsonb_array_elements(v.param_schema) field
			        WHERE field->>'field' IN ('size','resolution')) AS resolutions_supported`,
			string(modesJSON), string(resolutionsJSON)).
		Where("v.id = ? AND v.model_profile_id = ? AND NOT v.is_delete", *row.CurrentVersionID, price.ModelID).
		Scan(&supported)
	if check.Error != nil {
		return fmt.Errorf("check price rule coefficients: %w", check.Error)
	}
	if check.RowsAffected != 1 {
		return domain.ErrModelNotPublishable
	}
	if !supported.ModesSupported || !supported.ResolutionsSupported {
		return domain.ErrInvalidPriceRule
	}
	var fxRate *string
	if price.FXRateToCNY != "" {
		v := price.FXRateToCNY
		fxRate = &v
	}
	result := tx.Create(&priceRuleVersionInsertRow{
		ID:             price.ID,
		ModelProfileID: price.ModelID,
		VersionNo:      price.VersionNo,
		Unit:           string(price.Unit),
		Rule:           platformdb.JSONB(price.Rule),
		Currency:       price.Currency,
		FXRateToCNY:    fxRate,
		EffectiveFrom:  price.EffectiveFrom,
		CreateBy:       price.CreateBy,
		SourceURL:      price.SourceURL,
		ReviewedAt:     price.ReviewedAt,
	})
	if isUniqueViolation(result.Error, "uq_price_rule_version") {
		return ErrPriceVersionConflict
	}
	if result.Error != nil {
		return fmt.Errorf("insert price version: %w", result.Error)
	}
	if err := requireOneRow(result, "insert price version"); err != nil {
		return err
	}
	result = tx.Table("catalog.model_profile").
		Where("id = ? AND revision = ? AND NOT is_delete", price.ModelID, expectedRevision).
		Updates(map[string]any{
			"revision":    gorm.Expr("revision + 1"),
			"update_time": gorm.Expr("now()"),
		})
	if result.Error != nil {
		return fmt.Errorf("advance model price revision: %w", result.Error)
	}
	if result.RowsAffected != 1 {
		return domain.ErrModelRevisionConflict
	}
	return nil
}

type priceRuleVersionInsertRow struct {
	ID             uuid.UUID        `gorm:"column:id"`
	ModelProfileID uuid.UUID        `gorm:"column:model_profile_id"`
	VersionNo      int              `gorm:"column:version_no"`
	Unit           string           `gorm:"column:unit"`
	Rule           platformdb.JSONB `gorm:"column:rule;type:jsonb"`
	Currency       string           `gorm:"column:currency"`
	FXRateToCNY    *string          `gorm:"column:fx_rate_to_cny"`
	EffectiveFrom  time.Time        `gorm:"column:effective_from"`
	CreateBy       uuid.UUID        `gorm:"column:create_by"`
	SourceURL      string           `gorm:"column:source_url"`
	ReviewedAt     *time.Time       `gorm:"column:reviewed_at"`
}

func (priceRuleVersionInsertRow) TableName() string { return "catalog.price_rule_version" }

type priceRulePublishedAuditEvent struct {
	EventID    uuid.UUID `json:"event_id"`
	EventType  string    `json:"event_type"`
	OccurredAt time.Time `json:"occurred_at"`
	OrgID      uuid.UUID `json:"org_id"`
	Actor      struct {
		Kind string    `json:"kind"`
		ID   uuid.UUID `json:"id"`
	} `json:"actor"`
	Aggregate struct {
		Type string    `json:"type"`
		ID   uuid.UUID `json:"id"`
	} `json:"aggregate"`
	Data struct {
		Action string `json:"action"`
		Object struct {
			Type string    `json:"type"`
			ID   uuid.UUID `json:"id"`
		} `json:"object"`
		RequestID string `json:"request_id"`
		After     struct {
			VersionID     uuid.UUID        `json:"version_id"`
			VersionNo     int              `json:"version_no"`
			Unit          domain.PriceUnit `json:"unit"`
			Currency      string           `json:"currency"`
			EffectiveFrom time.Time        `json:"effective_from"`
			Revision      int64            `json:"revision"`
		} `json:"after"`
	} `json:"data"`
}

func validPriceRulePublishedAudit(actorID, orgID uuid.UUID, price domain.PriceRuleVersion, expectedRevision int64, event identityapp.OutboxEvent) bool {
	if event.ID == uuid.Nil || event.Topic != "glowloom.audit.recorded" ||
		event.PartitionKey != orgID.String() || len(event.Payload) == 0 || len(event.Payload) > 32*1024 {
		return false
	}
	var payload priceRulePublishedAuditEvent
	if !decodeCredentialEvent(event.Payload, &payload) || payload.EventID != event.ID ||
		payload.EventType != event.Topic || payload.OccurredAt.IsZero() || payload.OrgID != orgID ||
		payload.Actor.Kind != "user" || payload.Actor.ID != actorID ||
		payload.Aggregate.Type != "audit" || payload.Aggregate.ID != event.ID ||
		payload.Data.Action != "price.published" ||
		payload.Data.Object.Type != "model_profile" || payload.Data.Object.ID != price.ModelID ||
		payload.Data.After.VersionID != price.ID || payload.Data.After.VersionNo != price.VersionNo ||
		payload.Data.After.Unit != price.Unit || payload.Data.After.Currency != price.Currency ||
		!payload.Data.After.EffectiveFrom.Equal(price.EffectiveFrom) ||
		payload.Data.After.Revision != expectedRevision+1 {
		return false
	}
	requestID, err := uuid.Parse(payload.Data.RequestID)
	return err == nil && requestID != uuid.Nil && requestID.String() == payload.Data.RequestID
}

var _ application.PublishPriceRuleStore = (*Store)(nil)
