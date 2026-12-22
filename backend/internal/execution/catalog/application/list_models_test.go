package application

import (
	"context"
	"testing"

	"github.com/google/uuid"

	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type stubListModelsStore struct {
	page ModelCatalogPage
}

func (s *stubListModelsStore) ListModelsForProject(context.Context, identityapp.Principal, ListModelsInput) (ModelCatalogPage, error) {
	items := make([]ModelCatalogItem, len(s.page.Models))
	copy(items, s.page.Models)
	return ModelCatalogPage{Models: items, Next: s.page.Next}, nil
}

func TestListModelsQueryInlineLogoURLs(t *testing.T) {
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New()}
	projectID := uuid.New()
	logoA := uuid.New()
	logoMissing := uuid.New()

	store := &stubListModelsStore{
		page: ModelCatalogPage{
			Models: []ModelCatalogItem{
				{ID: uuid.New(), Key: "m1", ProviderLogoAssetID: &logoA},
				{ID: uuid.New(), Key: "m2", ProviderLogoAssetID: &logoA},
				{ID: uuid.New(), Key: "m3", ProviderLogoAssetID: nil},
				{ID: uuid.New(), Key: "m4", ProviderLogoAssetID: &logoMissing},
			},
		},
	}

	calls := 0
	var requested []uuid.UUID
	q := NewListModelsQuery(store).WithLogoURLs(func(_ context.Context, ids []uuid.UUID) map[uuid.UUID]string {
		calls++
		requested = append([]uuid.UUID(nil), ids...)
		return map[uuid.UUID]string{logoA: "https://cdn.example/logo-a.png"}
	})

	page, err := q.Execute(t.Context(), actor, ListModelsInput{ProjectID: projectID, Limit: 20})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if calls != 1 {
		t.Fatalf("expected 1 batch logo lookup, got %d", calls)
	}
	if len(requested) != 2 || requested[0] != logoA || requested[1] != logoMissing {
		t.Fatalf("expected deduplicated logo IDs, got %v", requested)
	}
	if page.Models[0].ProviderLogoURL != "https://cdn.example/logo-a.png" ||
		page.Models[1].ProviderLogoURL != "https://cdn.example/logo-a.png" ||
		page.Models[2].ProviderLogoURL != "" ||
		page.Models[3].ProviderLogoURL != "" {
		t.Fatalf("unexpected logo URLs: %+v", page.Models)
	}
}
