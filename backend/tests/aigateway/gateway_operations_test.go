package aigateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type readerFunc func(context.Context, contract.GatewayReadRequest) (contract.GatewayReadResult, error)

func (f readerFunc) ReadGateway(ctx context.Context, in contract.GatewayReadRequest) (contract.GatewayReadResult, error) {
	return f(ctx, in)
}

func TestGatewayReadAccountScopeAndOutage(t *testing.T) {
	const url = "https://openrouter.ai/api/v1"
	var calls []string
	var denied bool
	gateway := readerFunc(func(_ context.Context, in contract.GatewayReadRequest) (contract.GatewayReadResult, error) {
		calls = append(calls, in.Kind)
		require.Equal(t, url, in.BaseURL)
		require.Equal(t, "fixture", in.APIKey)
		if denied {
			return contract.GatewayReadResult{Status: 401, Payload: []byte("must never appear")}, nil
		}
		switch in.Kind {
		case "router_key":
			return contract.GatewayReadResult{Status: 200, Payload: []byte(`{"data":{"label":"test"}}`)}, nil
		case "router_models":
			return contract.GatewayReadResult{Status: 200, Payload: []byte(`{"data":[{"id":"only-account"}]}`)}, nil
		default:
			return contract.GatewayReadResult{}, errors.New("unexpected operation")
		}
	})
	route := domain.Route{Protocol: "chat", BaseURL: url}
	checker := mediaClient(func(*http.Request) (*http.Response, error) { t.Fatal("direct exit attempted"); return nil, nil }).WithReadGateway(gateway)
	result, err := checker.DiscoverAccountModels(t.Context(), route, "fixture")
	require.NoError(t, err)
	require.Equal(t, []string{"only-account"}, result)
	require.Equal(t, []string{"router_key", "router_models"}, calls)
	denied = true
	_, err = checker.DiscoverAccountModels(t.Context(), route, "fixture")
	require.ErrorIs(t, err, domain.ErrProviderKeyRejected)
	request := catalog.DiscoveryRequest{PresetID: "openrouter", BaseURL: url, Secret: model.CredentialSecret{APIKey: "fixture"}}
	before := len(calls)
	res, err := catalog.NewGatewayDiscoverer(gateway).FetchModels(t.Context(), request)
	require.Error(t, err)
	require.NotContains(t, err.Error(), "must never appear")
	require.False(t, res.Verified)
	require.Equal(t, []string{"router_models"}, calls[before:])
	_, err = catalog.NewGatewayDiscoverer(nil).FetchModels(t.Context(), request)
	require.ErrorIs(t, err, model.ErrUnavailable)
	_, err = provider.New(nil, nil).DiscoverAccountModels(t.Context(), route, "fixture")
	require.ErrorIs(t, err, domain.ErrUnavailable)
}

func TestGatewayReadBillChecksOriginalModelAndID(t *testing.T) {
	const original = "gen-original-0000"
	r := mediaDispatch(t, "openrouter", "image.generate", "text2image", "vendor/image").Route
	r.Purchase = domain.Price{Currency: "USD", FX: "7", Multiplier: "1", Discount: "1", MediaTariff: &domain.MediaTariff{Meter: domain.ReportedImageAmount, Adapter: "openrouter", MaxQuantity: 8}}
	id, modelID := original, r.UpstreamModel
	reads := 0
	gateway := readerFunc(func(_ context.Context, in contract.GatewayReadRequest) (contract.GatewayReadResult, error) {
		reads++
		require.Equal(t, "router_cost", in.Kind)
		require.Equal(t, original, in.ResourceID)
		require.Equal(t, r.BaseURL, in.BaseURL)
		return contract.GatewayReadResult{Status: 200, Payload: fmt.Appendf(nil, `{"data":{"id":%q,"model":%q,"total_cost":0.066}}`, id, modelID)}, nil
	})
	client := provider.New(keyFixture{}, nil).WithReadGateway(gateway)
	usage, err := client.ReadImageCost(t.Context(), r, original)
	require.NoError(t, err)
	require.Equal(t, "0.066", usage.ProviderAmount.String())
	id = "gen-unrelated-0000"
	_, err = client.ReadImageCost(t.Context(), r, original)
	require.ErrorIs(t, err, domain.ErrUnknown)
	id, modelID = original, "other"
	_, err = client.ReadImageCost(t.Context(), r, original)
	require.ErrorIs(t, err, domain.ErrUnknown)
	_, err = client.ReadImageCost(t.Context(), r, "../other")
	require.ErrorIs(t, err, domain.ErrUnavailable)
	require.Equal(t, 3, reads)
}

func TestGatewayReadHTTPAndMissingService(t *testing.T) {
	token := strings.Repeat("z", 32)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/gateway/v2/operations" || r.Method != "POST" || r.Header.Get("X-Agent-Audience") != "ai-gateway" || r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(403)
			return
		}
		var in contract.GatewayReadRequest
		if json.NewDecoder(r.Body).Decode(&in) != nil || in.Kind != "models" || in.APIKey != "fixture" {
			w.WriteHeader(400)
			return
		}
		_ = json.NewEncoder(w).Encode(contract.GatewayReadResult{Status: 200, Payload: []byte(`{"data":[{"id":"test-model"}]}`)})
	}))
	defer server.Close()
	cl, err := runtimeclient.NewGatewayClient(server.URL, token)
	require.NoError(t, err)
	defer func() { require.NoError(t, cl.Close()) }()
	discovery := catalog.NewGatewayDiscoverer(cl)
	in := catalog.DiscoveryRequest{PresetID: "openai", BaseURL: "https://example.invalid/v1", Secret: model.CredentialSecret{APIKey: "fixture"}}
	res, err := discovery.FetchModels(t.Context(), in)
	require.NoError(t, err)
	require.True(t, res.Verified)
	require.Len(t, res.Models, 1)
	require.Equal(t, "test-model", res.Models[0].ID)
	server.Close()
	_, err = discovery.FetchModels(t.Context(), in)
	require.ErrorIs(t, err, model.ErrUnavailable)
}
