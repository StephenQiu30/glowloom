package agentfixture

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewayapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

// ImageReceiptProvider returns distinct, in-memory PNG outputs and never contacts a supplier.
type ImageReceiptProvider struct {
	body  []byte
	usage gateway.Usage
	Sends int
}

// Send reports a cost computed by the selected test route for the generated fixture.
func (p *ImageReceiptProvider) Send(_ context.Context, dispatch gatewayapp.Dispatch, _ func(json.RawMessage) error) (gateway.Receipt, error) {
	p.Sends++
	cost, err := dispatch.Route.Purchase.Cost(p.usage)
	return gateway.Receipt{Body: p.body, Usage: p.usage, PurchaseMicros: cost}, err
}

// PublishImageModel publishes a local fixture with multi-image pricing.
func PublishImageModel(t *testing.T, store *gatewaypg.Store) gateway.Model {
	t.Helper()
	return publishImageModel(t, store, false)
}

// PublishFramedImageModel allows a creator to pick a frame in a local quote.
func PublishFramedImageModel(t *testing.T, store *gatewaypg.Store) gateway.Model {
	t.Helper()
	return publishImageModel(t, store, true)
}

func publishImageModel(t *testing.T, store *gatewaypg.Store, framed bool) gateway.Model {
	t.Helper()
	adapter, upstream := "volcengine_ark", "doubao-seedream-5-0-pro-260628"
	if framed {
		adapter, upstream = "openrouter", "fixture/portrait"
	}
	spec, ok := catalog.GetAdapterSpec(adapter)
	require.True(t, ok)
	model := gateway.Model{MaxInput: 8192, MaxOutput: 1000}
	model.ID, model.Name, model.Protocol = uuid.New(), "reference-"+uuid.NewString(), "media"
	model.Capability, model.Modes, model.OutputPolicy = "image.generate", []string{"text2image", "image2image"}, "provider_success_v1"
	model.PurchaseCap = 10_000_000
	model.Price = gateway.Price{Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1",
		Source: &gateway.PriceSource{Adapter: adapter, Upstream: upstream},
		MediaTariff: &gateway.MediaTariff{Meter: gateway.ArkImagePixels, MaxQuantity: 8,
			Image: &gateway.ImagePixelTariff{GroupMax: 4, Tiers: []gateway.ImagePixelTier{{UnitPrice: "0.30"}}, ReferenceUnitPrice: "0.02"}}}
	model.Parameters = map[string]gateway.Parameter{"size": {Type: "string", Default: json.RawMessage(`"1K"`)}}
	if framed {
		model.Price.MediaTariff = nil
		model.Price.Request = 300000
		model.Parameters = map[string]gateway.Parameter{}
		model.Parameters["aspect_ratio"] = gateway.Parameter{Type: "string", Enum: []json.RawMessage{json.RawMessage(`"9:16"`), json.RawMessage(`"1:1"`)}}
	}
	require.NoError(t, store.PublishModel(t.Context(), model))
	config := catalog.ProviderConfig{AdapterKey: adapter, BaseURL: spec.AllowedBaseURL, Region: spec.AllowedRegion, Capabilities: []string{"image"}, TimeoutSeconds: 30, ConcurrencyLimit: 1, RateLimitPerMin: 60}
	raw, err := json.Marshal(config)
	require.NoError(t, err)
	route := gateway.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "media", BaseURL: config.BaseURL, UpstreamModel: upstream, Purchase: model.Price, DriverConfig: raw}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 100, 10000))
	return model
}

// ImageReceipts builds the provider for the requested number of images.
func ImageReceipts(t *testing.T, count int) *ImageReceiptProvider {
	t.Helper()
	return receipts(t, count, 32, 32, true)
}

// PixelReceipt provides a different PNG for a new revision under pixel pricing.
func PixelReceipt(t *testing.T, width, height int) *ImageReceiptProvider {
	t.Helper()
	return receipts(t, 1, width, height, true)
}

// FramedReceipt provides a single local PNG billed per request.
func FramedReceipt(t *testing.T, width, height int) *ImageReceiptProvider {
	t.Helper()
	return receipts(t, 1, width, height, false)
}

func receipts(t *testing.T, count, width, height int, pixels bool) *ImageReceiptProvider {
	t.Helper()
	output := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded, TaskID: "images"}
	provider := &ImageReceiptProvider{}
	for i := 0; i < count; i++ {
		var body bytes.Buffer
		require.NoError(t, png.Encode(&body, image.NewRGBA(image.Rect(0, 0, width+i, height))))
		if pixels {
			provider.usage.ImagePixels[i] = int64((width + i) * height)
		}
		output.Images = append(output.Images, operation.GeneratedImage{Bytes: body.Bytes(), MediaType: "image/png"})
	}
	result, err := json.Marshal(output)
	require.NoError(t, err)
	provider.body = result
	return provider
}
