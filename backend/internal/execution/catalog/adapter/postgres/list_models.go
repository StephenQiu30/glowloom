package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// ErrModelCatalogProjectNotFound also hides projects outside the actor's organization.
var ErrModelCatalogProjectNotFound = application.ErrModelCatalogProjectNotFound

// ListModelsForProject reads a bounded page after locking the live actor,
// organization, and project in the same transaction as the catalog query.
func (s *Store) ListModelsForProject(ctx context.Context, actor identityapp.Principal, input application.ListModelsInput) (application.ModelCatalogPage, error) {
	if s == nil || s.db == nil || input.ProjectID == uuid.Nil || input.Limit < 0 || input.Limit > 200 ||
		(input.After != nil && (strings.TrimSpace(input.After.Key) == "" || input.After.ID == uuid.Nil)) {
		return application.ModelCatalogPage{}, application.ErrInvalidModelCatalog
	}
	if actor.ID == uuid.Nil || actor.OrgID == uuid.Nil {
		return application.ModelCatalogPage{}, identityapp.ErrForbidden
	}
	if input.Limit == 0 {
		input.Limit = 20
	}
	page := application.ModelCatalogPage{Models: []application.ModelCatalogItem{}}
	err := platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		page = application.ModelCatalogPage{Models: []application.ModelCatalogItem{}}
		if err := s.requireProject(tx, actor, input.ProjectID); err != nil {
			return err
		}
		var project struct{ AllowOverseasModels bool }
		result := tx.Table("workspace.project").
			Select("allow_overseas_models").
			Where("id = ? AND org_id = ? AND status = ? AND NOT is_delete", input.ProjectID, actor.OrgID, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&project)
		if result.Error != nil {
			return fmt.Errorf("read model catalog project: %w", result.Error)
		}
		if result.RowsAffected != 1 {
			return ErrModelCatalogProjectNotFound
		}
		managedCloud := domain.ManagedCloudSQLInList()
		publishedVer := fmt.Sprintf(publishedVersion, managedCloud)
		saleJoin := fmt.Sprintf(currentSaleJoin, managedCloud, "transaction_timestamp()")
		presetEnabled := fmt.Sprintf(publishedPresetEnabled, managedCloud)
		buildBatchQuery := func(cursor *application.ModelCatalogCursor) *gorm.DB {
			q := tx.Table("catalog.model_profile AS m").
				Select(`m.id, published.id AS release_id, m.model_key, m.display_name, m.capability, m.status,
					to_jsonb(cap.input_roles)::text AS input_roles,
					provider.logo_asset_id AS provider_logo_asset_id, provider.id AS provider_id, provider.name AS provider_name, provider.adapter_key AS provider_adapter_key,
					provider.region AS provider_region, provider.status AS provider_status,
					(c.id IS NOT NULL) AS credential_present,
					c.last_test_result AS credential_test_result,
					v.id AS version_id, v.version_no AS version_no,
					to_jsonb(v.modes)::text AS version_modes,
					v.limits::text AS version_limits,
					v.param_schema::text AS version_param_schema,
					pr.source_url AS price_source_url, pr.reviewed_at AS price_reviewed_at, pr.id AS price_id, pr.version_no AS price_version_no,
					pr.unit AS price_unit,
					pr.currency::text AS price_currency,
					pr.fx_rate_to_cny::text AS price_fx_rate_to_cny,
					pr.effective_from AS price_effective_from`).
				Joins("JOIN catalog.provider AS provider ON provider.id = m.provider_id AND NOT provider.is_delete").
				Joins(activeReleaseJoin).
				Joins("JOIN catalog.capability AS cap ON cap.key = m.capability AND NOT cap.is_delete").
				Joins("LEFT JOIN catalog.model_profile_version AS v ON v.id = "+publishedVer+" AND v.model_profile_id = m.id AND NOT v.is_delete").
				Joins("LEFT JOIN catalog.provider_credential AS c ON c.provider_id = provider.id AND c.status = 'active' AND NOT c.is_delete").
				Joins("LEFT JOIN "+saleJoin+" AS pr ON true").
				Where("NOT m.is_delete AND m.status <> 'archived' AND provider.status <> 'archived' AND "+presetEnabled+" AND (? OR provider.region = 'domestic')", project.AllowOverseasModels).
				Where("(? = '' OR m.model_key = ?)", input.ModelKey, input.ModelKey).
				Where("(? = '' OR m.capability = ?)", input.Capability, input.Capability).
				Where("(? = '' OR ? = ANY(v.modes))", input.Mode, input.Mode)
			if input.After != nil {
				q = q.Where("(m.model_key, m.id) > (?, ?)", input.After.Key, input.After.ID)
			}
			if cursor != nil {
				q = q.Where("(m.model_key, m.id) > (?, ?)", cursor.Key, cursor.ID)
			}
			return q.Order("m.model_key, m.id").Limit(200)
		}
		var scanAfter *application.ModelCatalogCursor
		more := false
		for {
			var rows []modelCatalogRow
			if err := buildBatchQuery(scanAfter).Scan(&rows).Error; err != nil {
				return fmt.Errorf("read project model catalog: %w", err)
			}
			ids := make([]uuid.UUID, 0, len(rows))
			for _, row := range rows {
				ids = append(ids, row.ID)
			}
			availability, err := readModelAvailability(tx, ids)
			if err != nil {
				return err
			}
			availableRows := make([]modelCatalogRow, 0, len(rows))
			for _, row := range rows {
				if availability[row.ID].AvailableForMode(input.Mode) {
					availableRows = append(availableRows, row)
				}
			}
			if err := loadModelCatalogPriceRules(ctx, tx, availableRows); err != nil {
				return err
			}
			for _, row := range availableRows {
				item, err := row.item()
				if err != nil {
					return err
				}
				item.ModelAvailability = availability[row.ID]
				page.Models = append(page.Models, item)
				if len(page.Models) > input.Limit {
					more = true
					break
				}
			}
			if more || len(rows) < 200 {
				break
			}
			last := rows[len(rows)-1]
			scanAfter = &application.ModelCatalogCursor{Key: last.ModelKey, ID: last.ID}
		}
		if more {
			page.Models = page.Models[:input.Limit]
		}

		if more {
			last := page.Models[len(page.Models)-1]
			page.Next = &application.ModelCatalogCursor{Key: last.Key, ID: last.ID}
		}
		return nil
	})
	if err != nil {
		return application.ModelCatalogPage{}, fmt.Errorf("list models for project: %w", err)
	}
	return page, nil
}

func (s *Store) requireProject(tx *gorm.DB, actor identityapp.Principal, project uuid.UUID) error {
	if s.projects == nil || s.projects(tx) == nil {
		return identityapp.ErrForbidden
	}
	return s.projects(tx).AuthorizeCatalog(tx.Statement.Context, actor, project)
}

type modelCatalogRow struct {
	ProviderLogoAssetID  *uuid.UUID
	ID                   uuid.UUID
	ReleaseID            *uuid.UUID
	ModelKey             string
	DisplayName          string
	Capability           string
	InputRoles           string
	Status               string
	ProviderID           uuid.UUID
	ProviderName         string
	ProviderAdapterKey   string
	ProviderRegion       string
	ProviderStatus       string
	CredentialPresent    bool
	CredentialTestResult *string
	VersionID            *uuid.UUID
	VersionNo            *int
	VersionModes         *string
	VersionLimits        *string
	VersionParamSchema   *string
	PriceSourceURL       *string
	PriceReviewedAt      *time.Time
	PriceID              *uuid.UUID
	PriceVersionNo       *int
	PriceUnit            *string
	PriceRule            *string
	PriceCurrency        *string
	PriceFXRateToCNY     *string
	PriceEffectiveFrom   *time.Time
}

func (row modelCatalogRow) item() (application.ModelCatalogItem, error) {
	var roles []string
	if err := json.Unmarshal([]byte(row.InputRoles), &roles); err != nil {
		return application.ModelCatalogItem{}, fmt.Errorf("decode model input roles: %w", err)
	}
	item := application.ModelCatalogItem{
		ID: row.ID, Key: row.ModelKey, DisplayName: row.DisplayName,
		Capability: row.Capability, Status: domain.ModelStatus(row.Status),
		InputRoles:          roles,
		ProviderLogoAssetID: row.ProviderLogoAssetID, ProviderID: row.ProviderID, ProviderName: row.ProviderName, ProviderAdapterKey: row.ProviderAdapterKey,
		ProviderRegion:    domain.Region(row.ProviderRegion),
		ProviderStatus:    domain.ProviderStatus(row.ProviderStatus),
		CredentialPresent: row.CredentialPresent,
	}
	if row.ReleaseID != nil {
		item.ReleaseID = *row.ReleaseID
	}
	if row.CredentialTestResult != nil {
		result := domain.TestResult(*row.CredentialTestResult)
		item.CredentialTestResult = &result
	}
	if row.VersionID != nil {
		if row.VersionNo == nil || row.VersionModes == nil || row.VersionLimits == nil || row.VersionParamSchema == nil {
			return application.ModelCatalogItem{}, application.ErrInvalidModelCatalog
		}
		var modes []string
		if err := json.Unmarshal([]byte(*row.VersionModes), &modes); err != nil {
			return application.ModelCatalogItem{}, fmt.Errorf("decode current model modes: %w", err)
		}
		var limits struct {
			ContextWindow int `json:"context_window"`
		}
		if err := json.Unmarshal([]byte(*row.VersionLimits), &limits); err != nil {
			return application.ModelCatalogItem{}, fmt.Errorf("decode current model limits: %w", err)
		}
		item.CurrentVersion = &application.ModelCatalogVersion{
			ID: *row.VersionID, VersionNo: *row.VersionNo, ContextWindow: limits.ContextWindow, Modes: modes,
			Limits:      json.RawMessage(*row.VersionLimits),
			ParamSchema: json.RawMessage(*row.VersionParamSchema),
		}
	}
	if row.PriceID != nil {
		if row.PriceVersionNo == nil || row.PriceUnit == nil || row.PriceRule == nil ||
			row.PriceCurrency == nil || row.PriceEffectiveFrom == nil {
			return application.ModelCatalogItem{}, application.ErrInvalidModelCatalog
		}
		item.CurrentPrice = &application.ModelCatalogPrice{
			SourceURL: row.PriceSourceURL, ReviewedAt: row.PriceReviewedAt, ID: *row.PriceID, VersionNo: *row.PriceVersionNo, Unit: *row.PriceUnit,
			Rule: json.RawMessage(*row.PriceRule), Currency: *row.PriceCurrency,
			FXRateToCNY: row.PriceFXRateToCNY, EffectiveFrom: *row.PriceEffectiveFrom,
		}
	}
	return item, nil
}

var _ application.ListModelsStore = (*Store)(nil)
