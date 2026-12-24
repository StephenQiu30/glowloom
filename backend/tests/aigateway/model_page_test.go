package aigateway_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/ingress"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestGatewayModelPage(t *testing.T) {
	f := newReleaseAccount(t)
	ctx := t.Context()
	var selections []gwmodel.ChannelModelSelection
	for i := 0; i < 11; i++ {
		selections = append(selections, gwmodel.ChannelModelSelection{LogicalCode: f.name + "-" + string(rune('a'+i)), UpstreamModelID: "upstream-" + uuid.NewString(), Capability: "chat", Enabled: true, Protocol: "openai_chat"})
	}
	selections[0].PurchasePrice = &gwmodel.PriceSpec{Currency: "USD", InputPerMillion: 999}
	ch, err := f.catalog.SaveChannelSelection(ctx, catalog.SaveChannelInput{Name: "channel_%" + f.name, PresetID: "openai", APIFormat: "openai", BaseURL: "https://api.openai.com/v1", APIKey: "isolated-page-test", QuotaGroup: uuid.NewString(), MaxConcurrency: 1, RPMLimit: 10, SelectedModels: selections})
	require.NoError(t, err)
	for _, selected := range ch.SelectedModels {
		require.Nil(t, selected.PurchasePrice)
	}
	router := gin.New()
	h := ingress.HTTPHandler{Service: &ingress.Service{Store: f.catalog}, AuthorizeAdmin: func(*gin.Context) error { return nil }}
	h.RegisterAdmin(router.Group("/api"))
	get := func(query string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/ai/admin/models?"+query, nil))
		return w
	}
	require.Equal(t, 400, get("page_size=999").Code)
	require.Equal(t, 400, get("page=-1").Code)
	require.Equal(t, 400, get("capability=bad").Code)
	w := get("search=" + url.QueryEscape(f.name))
	require.Equal(t, 200, w.Code)
	var response catalog.GatewayModelPage
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &response))
	require.Equal(t, 20, response.PageSize)
	require.Len(t, response.Models, 11)
	q := catalog.ModelQuery{Search: "CHANNEL_%" + strings.ToUpper(f.name), Capability: "chat", Page: 1, PageSize: 10}
	first, err := f.catalog.ListModelPage(ctx, q)
	require.NoError(t, err)
	require.EqualValues(t, 11, first.Total)
	require.Len(t, first.Models, 10)
	q.Page = 99
	last, err := f.catalog.ListModelPage(ctx, q)
	require.NoError(t, err)
	require.Equal(t, 2, last.Page)
	require.Len(t, last.Models, 1)
	m := last.Models[0]
	require.Len(t, m.ActiveRoutes, 1)
	for _, other := range first.Models {
		require.NotEqual(t, m.ID, other.ID)
	}
	q.Search = m.ActiveRoutes[0].UpstreamModelID
	one, err := f.catalog.ListModelPage(ctx, q)
	require.NoError(t, err)
	require.EqualValues(t, 1, one.Total)
	require.Equal(t, 1, one.Page)
	require.Equal(t, m.ID, one.Models[0].ID)
	require.False(t, m.CanToggle)
	require.NotEmpty(t, m.EnableSkipReason)
	enabled := true
	require.ErrorIs(t, f.catalog.UpdateLogicalModel(ctx, m.ID, catalog.UpdateLogicalModelInput{Enabled: &enabled}), gwmodel.ErrInvalid)
	q.Capability = "image"
	none, err := f.catalog.ListModelPage(ctx, q)
	require.NoError(t, err)
	require.Zero(t, none.Total)
	require.Empty(t, none.Models)
}

func TestGatewayModelPagePublication(t *testing.T) {
	f := newRelease(t)
	ctx := t.Context()
	result, err := f.catalog.ListModelPage(ctx, catalog.ModelQuery{Page: 1, PageSize: 20, Search: f.name})
	require.NoError(t, err)
	require.Len(t, result.Models, 1)
	admin := result.Models[0]
	require.True(t, admin.Available)
	require.True(t, admin.CanToggle)
	require.NotNil(t, admin.PublishedChat)
	require.NotEmpty(t, admin.CreditSummary)
	require.Equal(t, "已启用", admin.EnableSkipReason)
	models, err := f.catalog.ListLogicalModels(ctx, true)
	require.NoError(t, err)
	for _, m := range models {
		if m.ID != admin.ID {
			continue
		}
		require.Nil(t, m.PublishedChat)
		require.Empty(t, m.ConfiguredRoutes)
		require.Empty(t, m.ActiveRoutes)
		require.Len(t, m.Routes, 1)
		require.Nil(t, m.Routes[0].PurchasePrice)
		return
	}
	t.Fatal("published model missing from creator list")
}

func TestGatewayBatchDelete(t *testing.T) {
	a, b := newRelease(t), newRelease(t)
	router := gin.New()
	h := ingress.HTTPHandler{Service: &ingress.Service{Store: a.catalog}, AuthorizeAdmin: func(*gin.Context) error { return nil }}
	h.RegisterAdmin(router.Group("/api"))
	remove := func(ids ...uuid.UUID) int {
		data, err := json.Marshal(gin.H{"ids": ids})
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), "POST", "/api/ai/admin/models/batch-delete", strings.NewReader(string(data)))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}
	x, y := a.cmd.ModelID, b.cmd.ModelID
	require.Equal(t, 400, remove(x, x))
	require.Equal(t, 404, remove(x, uuid.New()))
	check := func(n int) {
		for _, f := range []*releaseFixture{a, b} {
			page, err := a.catalog.ListModelPage(t.Context(), catalog.ModelQuery{Page: 1, PageSize: 10, Search: f.name})
			require.NoError(t, err)
			require.Len(t, page.Models, n)
		}
	}
	check(1)
	require.Equal(t, 204, remove(y, x))
	check(0)
}
