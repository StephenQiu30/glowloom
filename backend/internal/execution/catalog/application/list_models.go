package application

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ErrInvalidModelCatalog means the internal request or stored page is invalid.
var ErrInvalidModelCatalog = errors.New("invalid model catalog")

// ErrModelCatalogProjectNotFound hides absent and out-of-organization projects.
var ErrModelCatalogProjectNotFound = errors.New("model catalog project not found")

// ModelCatalogCursor is an internal keyset position; API encoding is separate.
type ModelCatalogCursor struct {
	Key string
	ID  uuid.UUID
}

// ModelCatalogVersion is the current published configuration safe for display.
type ModelCatalogVersion struct {
	SupportsPiTools bool
	ID              uuid.UUID
	VersionNo       int
	ContextWindow   int
	Modes           []string
	Limits          json.RawMessage
	ParamSchema     json.RawMessage
}

// ModelCatalogPrice is the latest currently effective price rule.
type ModelCatalogPrice struct {
	SourceURL     *string
	ReviewedAt    *time.Time
	ID            uuid.UUID
	VersionNo     int
	Unit          string
	Rule          json.RawMessage
	Currency      string
	FXRateToCNY   *string
	EffectiveFrom time.Time
}

// ModelCatalogItem contains internal display data without credential secrets.
type ModelCatalogItem struct {
	ProviderLogoAssetID *uuid.UUID
	ProviderLogoURL     string
	ModelAvailability
	ID                   uuid.UUID
	ReleaseID            uuid.UUID
	Key                  string
	DisplayName          string
	Capability           string
	InputRoles           []string
	Status               domain.ModelStatus
	ProviderID           uuid.UUID
	ProviderName         string
	ProviderAdapterKey   string
	ProviderRegion       domain.Region
	ProviderStatus       domain.ProviderStatus
	CredentialPresent    bool
	CredentialTestResult *domain.TestResult
	CurrentVersion       *ModelCatalogVersion
	CurrentPrice         *ModelCatalogPrice
}

// ModelCatalogPage contains one bounded internal keyset page.
type ModelCatalogPage struct {
	Models []ModelCatalogItem
	Next   *ModelCatalogCursor
}

// ListModelsInput scopes the catalog to a live project and optional filters.
type ListModelsInput struct {
	ProjectID  uuid.UUID
	ModelKey   string
	Capability string
	Mode       string
	Limit      int
	After      *ModelCatalogCursor
}

// ListModelsStore rechecks the actor, organization, and project in one read transaction.
type ListModelsStore interface {
	ListModelsForProject(context.Context, identityapp.Principal, ListModelsInput) (ModelCatalogPage, error)
}

// LogoURLResolver batch-resolves short-lived preview URLs for provider logo assets.
type LogoURLResolver func(context.Context, []uuid.UUID) map[uuid.UUID]string

// ListModelsQuery validates the internal request and result bounds.
type ListModelsQuery struct {
	store    ListModelsStore
	logoURLs LogoURLResolver
}

// NewListModelsQuery injects the project-scoped catalog reader.
func NewListModelsQuery(store ListModelsStore) *ListModelsQuery {
	return &ListModelsQuery{store: store}
}

// WithLogoURLs binds a batch logo URL resolver for project model catalog reads.
func (q *ListModelsQuery) WithLogoURLs(resolve LogoURLResolver) *ListModelsQuery {
	q.logoURLs = resolve
	return q
}

// Execute returns display data for an actor with current project access.
func (q *ListModelsQuery) Execute(ctx context.Context, actor identityapp.Principal, input ListModelsInput) (ModelCatalogPage, error) {
	if q == nil || q.store == nil {
		return ModelCatalogPage{}, ErrInvalidModelCatalog
	}
	if actor.ID == uuid.Nil || actor.OrgID == uuid.Nil {
		return ModelCatalogPage{}, identityapp.ErrForbidden
	}
	if input.ProjectID == uuid.Nil || input.Limit < 0 || input.Limit > 200 || len(input.ModelKey) > 200 ||
		(input.After != nil && (strings.TrimSpace(input.After.Key) == "" || input.After.ID == uuid.Nil)) {
		return ModelCatalogPage{}, ErrInvalidModelCatalog
	}
	if input.Limit == 0 {
		input.Limit = 20
	}
	page, err := q.store.ListModelsForProject(ctx, actor, input)
	if err != nil {
		return ModelCatalogPage{}, fmt.Errorf("list project models: %w", err)
	}
	if len(page.Models) > input.Limit ||
		(page.Next != nil && (len(page.Models) == 0 || strings.TrimSpace(page.Next.Key) == "" || page.Next.ID == uuid.Nil)) {
		return ModelCatalogPage{}, ErrInvalidModelCatalog
	}
	if page.Models == nil {
		page.Models = []ModelCatalogItem{}
	}
	if q.logoURLs != nil && len(page.Models) > 0 {
		seen := make(map[uuid.UUID]struct{}, len(page.Models))
		ids := make([]uuid.UUID, 0, len(page.Models))
		for i := range page.Models {
			id := page.Models[i].ProviderLogoAssetID
			if id == nil || *id == uuid.Nil {
				continue
			}
			if _, ok := seen[*id]; ok {
				continue
			}
			seen[*id] = struct{}{}
			ids = append(ids, *id)
		}
		if len(ids) > 0 {
			urls := q.logoURLs(ctx, ids)
			for i := range page.Models {
				if page.Models[i].ProviderLogoAssetID != nil {
					page.Models[i].ProviderLogoURL = urls[*page.Models[i].ProviderLogoAssetID]
				}
			}
		}
	}
	return page, nil
}
