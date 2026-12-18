package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg" // Register JPEG dimension decoding.
	_ "image/png"  // Register PNG dimension decoding.
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"slices"
	"strings"
	"sync/atomic"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/providerhttp"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// MediaGateway delegates a single validated media operation to the Agent.
type MediaGateway interface {
	GenerateMedia(context.Context, *agentpb.GatewayMediaRequest) (*agentpb.GatewayMediaChunk, error)
}

// WithMediaGateway installs the SDK transport without changing polling or settlement.
func (c *Client) WithMediaGateway(g MediaGateway) *Client {
	configured := *c
	configured.mediaGateway = g
	return &configured
}

// MediaReferences resolves owned inputs to their exact original bytes or signed URL.
// The credential-owning worker injects ownership and version validation here.
type MediaReferences func(context.Context, application.Dispatch, []domain.Reference) ([]operation.ProviderReference, error)

// MediaDriverOption describes non-secret settings for an installed media driver.
type MediaDriverOption struct {
	Key        string              `json:"key"`
	Name       string              `json:"name"`
	BaseURL    string              `json:"base_url"`
	Region     catalog.Region      `json:"region"`
	Parameters map[string][]string `json:"parameters"`
	CustomURL  bool                `json:"custom_url"`
}

// MediaDriverOptions projects the catalog used by media dispatch into the admin form.
func MediaDriverOptions() []MediaDriverOption {
	options := []MediaDriverOption{}
	for _, spec := range catalog.AdapterSpecifications() {
		if _, ok := providerhttp.GetDriver(spec.AdapterKey); !ok || spec.AllowedBaseURL == "" {
			continue
		}
		parameters := make(map[string][]string)
		for _, capability := range []string{"image", "video", "audio"} {
			if slices.Contains(spec.Capabilities, capability) {
				key := capability + ".generate"
				parameters[key] = append([]string{}, spec.ParameterFields[key]...)
			}
		}
		if len(parameters) > 0 {
			options = append(options, MediaDriverOption{
				Key: spec.AdapterKey, Name: spec.DisplayName, BaseURL: spec.AllowedBaseURL,
				Region: spec.AllowedRegion, Parameters: parameters, CustomURL: spec.AdapterKey == "openai",
			})
		}
	}
	return options
}

// WithMediaReferences returns a copy with the trusted reference resolver installed.
func (c *Client) WithMediaReferences(resolve MediaReferences) *Client {
	configured := *c
	configured.mediaReferences = resolve
	return &configured
}

// WithLookup injects DNS resolution while retaining all public-address checks.
func (c *Client) WithLookup(lookup func(context.Context, string, string) ([]netip.Addr, error)) *Client {
	configured := *c
	if lookup != nil {
		configured.lookup = lookup
	}
	return &configured
}

// mediaTransport fences every installed driver's HTTP request, including drivers
// that call http.Client directly. A dispatch can never issue a second request.
type mediaTransport struct {
	operation, taskID string
	callMode          string
	outputCount       int
	fence             fenced
	calls             atomic.Int32
	notSent           atomic.Bool
}

func (t *mediaTransport) useSDK(r *http.Request) bool {
	// Use native payloads for operations whose parameters are not represented by the SDK.
	if t.fence.client.mediaGateway == nil {
		return false
	}
	if t.operation == "video.generate" {
		switch t.fence.mediaAdapter {
		case "volcengine_ark", "openrouter", "volcengine_motion", "volcengine_avatar":
			return true
		}
	}
	if t.operation == "audio.generate" && t.fence.mediaAdapter == "volcengine_speech" {
		return true
	}
	if r.Method != http.MethodPost || r.Body == nil || r.ContentLength > 7<<20 {
		return false
	}
	base := t.fence.route.BaseURL
	switch t.fence.mediaAdapter {
	case "openai":
		return base == "https://api.openai.com/v1" && r.URL.String() == base+"/images/generations"
	case "volcengine_ark":
		return t.callMode != "image_layers" && t.outputCount == 1 &&
			base == "https://ark.cn-beijing.volces.com/api/v3" && r.URL.String() == base+"/images/generations"
	case "openrouter":
		return base == "https://openrouter.ai/api/v1" && r.URL.String() == base+"/images"
	}
	return false
}

func (t *mediaTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if t.calls.Add(1) != 1 {
		t.notSent.Store(false)
		return nil, domain.ErrUnknown
	}
	if t.fence.client.mediaGateway != nil {
		var payload []byte
		if r.Body != nil {
			defer func() { _ = r.Body.Close() }()
			var err error
			payload, err = io.ReadAll(io.LimitReader(r.Body, (64<<20)+1))
			if err != nil || len(payload) > 64<<20 {
				t.notSent.Store(true)
				return nil, application.ErrNotSent
			}
		}
		req := &agentpb.GatewayMediaRequest{Adapter: t.fence.mediaAdapter, BaseUrl: t.fence.route.BaseURL, ApiKey: t.fence.key, Payload: payload, TimeoutMs: 180000, Operation: t.operation, TaskId: t.taskID, ModelId: t.fence.route.UpstreamModel, RequestId: r.Header.Get("X-Api-Request-Id")}
		rte := t.fence.route
		req.Channel = &agentpb.GatewayCandidateChannel{ChannelId: rte.ID.String(), ProviderId: rte.Supplier.String(), CredentialVersion: rte.Credential.String() + ":" + rte.KeyID, QuotaGroupId: rte.Group, MaxConcurrency: rte.MaxConcurrency, RpmLimit: rte.RPMLimit}
		if t.fence.clientRequestID != "" {
			req.RequestId = t.fence.clientRequestID
		}
		if !t.useSDK(r) {
			path := r.URL.RequestURI()
			req.NativePath = &path
			if t.fence.mediaAdapter == "volcengine_music" {
				req.ApiKey = ""
				req.Channel.ExtraHeaders = map[string]string{}
				for _, k := range []string{"Authorization", "X-Date", "X-Content-Sha256"} {
					req.Channel.ExtraHeaders[k] = r.Header.Get(k)
				}
			}
		}
		reply, err := t.fence.client.mediaGateway.GenerateMedia(r.Context(), req)
		if err != nil || reply == nil || reply.HttpStatus < 200 || reply.HttpStatus > 599 {
			return nil, domain.ErrUnknown
		}
		header := make(http.Header)
		if operation.ValidProviderRequestID(reply.RequestId) {
			header.Set("X-Request-Id", reply.RequestId)
		}
		header.Set("Content-Type", reply.ContentType)
		return &http.Response{StatusCode: int(reply.HttpStatus), Header: header, Body: io.NopCloser(bytes.NewReader(reply.Data)), Request: r}, nil
	}
	var connected atomic.Bool
	ctx := httptrace.WithClientTrace(r.Context(), &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { connected.Store(true) }})
	response, err := t.fence.Do(r.WithContext(ctx))
	var networkErr *net.OpError
	if err != nil && !connected.Load() && (errors.Is(err, application.ErrNotSent) || errors.As(err, &networkErr) && networkErr.Op == "dial") {
		t.notSent.Store(true)
	}
	return response, err
}

func (c *Client) sendMedia(ctx context.Context, d application.Dispatch, key string) (domain.Receipt, error) {
	var config catalog.ProviderConfig
	model := d.Call.Model
	if json.Unmarshal(d.Route.DriverConfig, &config) != nil || config.Validate() != nil || config.BaseURL != d.Route.BaseURL || !slices.Contains([]string{"image.generate", "video.generate", "audio.generate"}, model.Capability) || !slices.Contains(config.Capabilities, strings.TrimSuffix(model.Capability, ".generate")) || !model.AcceptsMediaPrice(d.Route.Purchase) || !model.AcceptsMediaPrice(model.Price) ||
		model.VideoMetering != nil && config.AdapterKey != "volcengine_ark" || d.Call.Stream {
		return domain.Receipt{}, mediaPreflightError(d)
	}
	if model.Capability == "audio.generate" && slices.Contains(model.Modes, "text2audio") && config.AdapterKey != "volcengine_speech" &&
		(model.Price.MediaTariff == nil || model.Price.MediaTariff.ArkAudio == nil) {
		return domain.Receipt{}, mediaPreflightError(d)
	}
	if model.Price.MediaTariff != nil && !model.Price.MediaTariff.MatchesAdapter(config.AdapterKey) {
		return domain.Receipt{}, mediaPreflightError(d)
	}
	if _, installed := providerhttp.GetDriver(config.AdapterKey); !installed {
		return domain.Receipt{}, mediaPreflightError(d)
	}
	transport := &mediaTransport{operation: model.Capability, taskID: d.PollTask, fence: fenced{client: c, route: d.Route, key: key, mediaAdapter: config.AdapterKey, clientRequestID: arkClientRequestID(d)}}
	driver := providerhttp.NewClient(&http.Client{Transport: transport})
	var result operation.GenerationResult
	var err error
	if d.PollTask != "" {
		result, err = driver.Query(ctx, config, d.PollTask, key)
	} else {
		input, inputErr := c.mediaRequest(ctx, d, config)
		if inputErr != nil {
			return domain.Receipt{}, application.ErrNotSent
		}
		transport.callMode, transport.outputCount = input.Mode, input.OutputCount
		if tariff := model.Price.MediaTariff; tariff != nil && tariff.Meter == domain.ReportedImageAmount && tariff.Adapter == "vercel" {
			result, err = submitVercelImage(ctx, transport, input)
		} else {
			result, err = driver.Submit(ctx, input, key)
		}
		if transport.calls.Load() == 0 || transport.notSent.Load() {
			return domain.Receipt{}, application.ErrNotSent
		}
	}
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	return mediaReceipt(d, result)
}

func mediaPreflightError(d application.Dispatch) error {
	// A failed poll says nothing about whether the earlier paid submission ran.
	if d.PollTask != "" {
		return domain.ErrUnknown
	}
	return application.ErrNotSent
}

func (c *Client) mediaRequest(ctx context.Context, d application.Dispatch, config catalog.ProviderConfig) (operation.GenerationRequest, error) {
	var in domain.MediaInput
	decoder := json.NewDecoder(bytes.NewReader(d.Call.Raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil || decoder.Decode(new(any)) != io.EOF || in.Model != d.Call.Model.Name || in.Capability != d.Call.Model.Capability || !slices.Contains(d.Call.Model.Modes, in.Mode) || (in.OutputCount < 1 || in.OutputCount > d.Call.Model.MaxMediaOutputs()) || len(in.References) > d.Call.Model.MediaReferenceLimit() {
		return operation.GenerationRequest{}, application.ErrNotSent
	}
	// The installed Ark driver forces adaptive for this native model/mode.
	// Refuse a conflicting confirmed ratio before resolving or sending inputs.
	if config.AdapterKey == "volcengine_ark" && catalog.IsSeedance25Model(d.Route.UpstreamModel) && in.Capability == "video.generate" &&
		(in.Mode == "image2video" || in.Mode == "video_edit" || in.Mode == "video_extend") {
		for _, name := range []string{"ratio", "aspect_ratio"} {
			if value, present := in.Params[name]; present && value != "adaptive" {
				return operation.GenerationRequest{}, application.ErrNotSent
			}
		}
	}
	input := operation.GenerationRequest{Config: config, ModelID: d.Route.UpstreamModel, Capability: in.Capability, Mode: in.Mode, Prompt: in.Prompt, Params: in.Params, OutputCount: in.OutputCount, ProviderRequestID: d.Call.ID.String(), StrictSpeechTerminal: true, RequireSpeechTerminalUsage: d.Call.Model.Price.MediaTariff != nil && d.Call.Model.Price.MediaTariff.Meter == domain.SpeechCharacters}
	if len(in.References) > 0 {
		if c.mediaReferences == nil {
			return input, application.ErrNotSent
		}
		var err error
		input.References, err = c.mediaReferences(ctx, d, in.References)
		if err != nil || len(input.References) != len(in.References) {
			return input, application.ErrNotSent
		}
		for i, ref := range input.References {
			if ref.Role != in.References[i].Role || ref.URL == "" && len(ref.ImageBytes) == 0 {
				return input, application.ErrNotSent
			}
			if d.Call.Model.VideoMetering != nil {
				expectedKind := "image"
				switch ref.Role {
				case "reference_video":
					expectedKind = "video"
				case "reference_audio":
					expectedKind = "audio"
				}
				if ref.MediaKind != expectedKind {
					return input, application.ErrNotSent
				}
			}
		}
	}
	return input, nil
}

func mediaReceipt(d application.Dispatch, result operation.GenerationResult) (domain.Receipt, error) {
	receipt := domain.Receipt{UpstreamID: result.TaskID}
	if d.PollTask != "" && result.TaskID != d.PollTask {
		return receipt, domain.ErrUnknown
	}
	switch result.State {
	case operation.ProviderTaskQueued, operation.ProviderTaskPending, operation.ProviderTaskRunning:
		if result.TaskID == "" || d.PollTask == "" && result.Outcome != operation.ProviderOutcomeAccepted {
			return receipt, domain.ErrUnknown
		}
		receipt.Pending = true
		result.Outcome = operation.ProviderOutcomeAccepted
	case operation.ProviderTaskSucceeded:
		count := len(result.MediaArtifacts(strings.TrimSuffix(d.Call.Model.Capability, ".generate")))
		if d.PollTask == "" && result.Outcome != operation.ProviderOutcomeCompleted || count < 1 || count > 32 {
			return receipt, domain.ErrUnknown
		}
		if tariff := d.Call.Model.Price.MediaTariff; count > 1 && (tariff == nil || tariff.ArkAudio == nil && tariff.Image == nil) {
			return receipt, domain.ErrUnknown
		}
		result.Outcome = operation.ProviderOutcomeCompleted
	case operation.ProviderTaskFailed, operation.ProviderTaskCancelled, operation.ProviderTaskExpired:
		if !d.Call.Model.UsesVideoDeliveryMeter() || d.PollTask == "" {
			return receipt, domain.ErrUnknown
		}
		receipt.DeliveryFailed = true
	default:
		return receipt, domain.ErrUnknown
	}
	var err error
	receipt.Body, err = json.Marshal(result)
	if err != nil {
		return receipt, domain.ErrUnknown
	}
	if receipt.UpstreamID == "" {
		receipt.UpstreamID = result.ProviderLogID
	}
	if !receipt.Pending {
		if d.Call.Model.UsesOutputVideoDuration() {
			receipt.PurchasePending = true
			return receipt, nil
		}
		if d.Call.Model.VideoMetering != nil {
			var usage struct {
				CompletionTokens int64 `json:"completion_tokens"`
			}
			if json.Unmarshal(result.Usage, &usage) == nil {
				var intent domain.MediaInput
				if json.Unmarshal(d.Call.Raw, &intent) != nil {
					return receipt, domain.ErrUnknown
				}
				receipt.Usage = intent.VideoUsage(usage.CompletionTokens)
			}
			if !receipt.Usage.IsVideoUsage() {
				receipt.Usage = domain.Usage{}
				receipt.PurchasePending = true
				return receipt, nil
			}
		}
		if tariff := d.Call.Model.Price.MediaTariff; tariff != nil {
			if tariff.UsesAuthorizedCeiling() {
				usage, actualErr := imageUsage(tariff.Meter, result.Usage)
				if actualErr != nil {
					receipt.PurchasePending = true
					return receipt, nil
				}
				receipt.Usage = usage
			}
			var usage map[string]json.RawMessage
			usageErr := json.Unmarshal(result.Usage, &usage)
			if usageErr != nil && !tariff.UsesAuthorizedCeiling() && tariff.Meter != domain.ArkImagePixels && tariff.ArkAudio == nil {
				return receipt, domain.ErrUnknown
			}
			switch tariff.Meter {
			case domain.ArkAudioDuration:
				var intent domain.MediaInput
				if json.Unmarshal(d.Call.Raw, &intent) != nil ||
					json.Unmarshal(usage["duration_ms"], &receipt.Usage.AudioDurationMS) != nil ||
					receipt.Usage.AudioDurationMS <= 0 {
					receipt.PurchasePending = true
					return receipt, nil
				}
				receipt.Usage.AudioMode = intent.Mode
			case domain.ArkImagePixels:
				var intent domain.MediaInput
				if json.Unmarshal(d.Call.Raw, &intent) != nil {
					return receipt, domain.ErrUnknown
				}
				receipt.Usage, err = arkImageUsage(result, intent, *tariff.Image)
				if err != nil {
					receipt.PurchasePending = true
					return receipt, nil
				}
			case domain.SpeechCharacters:
				if result.ProviderTerminalCode != 20000000 || json.Unmarshal(usage["text_words"], &receipt.Usage.Characters) != nil {
					return receipt, domain.ErrUnknown
				}
			case domain.OriginalAudioSeconds:
				seconds, err := operation.ParseAudioDurationSeconds(usage["original_duration"], tariff.MaxQuantity)
				if err != nil {
					return receipt, domain.ErrUnknown
				}
				receipt.Usage.OriginalSeconds = seconds
			}
		}
		receipt.PurchaseMicros, err = d.Route.Purchase.Cost(receipt.Usage)
		if err == nil && d.Call.Model.Price.MediaTariff != nil {
			_, err = d.Call.Model.Price.Cost(receipt.Usage)
		}
		if tariff := d.Call.Model.Price.MediaTariff; err != nil && tariff != nil && (tariff.UsesAuthorizedCeiling() || tariff.ArkAudio != nil || tariff.Image != nil) {
			receipt.Usage = domain.Usage{}
			receipt.PurchasePending = true
			receipt.PurchaseMicros = 0
			return receipt, nil
		}
	}
	return receipt, err
}

func arkImageUsage(result operation.GenerationResult, in domain.MediaInput, tariff domain.ImagePixelTariff) (domain.Usage, error) {
	usage := domain.Usage{ImageLayers: in.Mode == "image_layers", ReferenceImages: int64(len(in.References))}
	if len(result.Images) == 1 && !usage.ImageLayers && in.OutputCount == 1 {
		cfg, _, err := image.DecodeConfig(bytes.NewReader(result.Images[0].Bytes))
		if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 32768 || cfg.Height > 32768 {
			return domain.Usage{}, domain.ErrUnknown
		}
		usage.ImagePixels[0] = int64(cfg.Width) * int64(cfg.Height)
		return usage, nil
	}
	var measured struct {
		GeneratedImages int    `json:"generated_images"`
		InputImages     *int64 `json:"input_images"`
	}
	if json.Unmarshal(result.Usage, &measured) != nil || measured.GeneratedImages != len(result.Artifacts) ||
		measured.GeneratedImages < 1 || measured.GeneratedImages > in.ImageLayerCount(tariff) ||
		measured.InputImages != nil && *measured.InputImages != usage.ReferenceImages {
		return domain.Usage{}, domain.ErrUnknown
	}
	for i, item := range result.Artifacts {
		var metadata struct {
			Size string `json:"size"`
		}
		if json.Unmarshal(item.Metadata, &metadata) != nil {
			return domain.Usage{}, domain.ErrUnknown
		}
		pixels, ok := catalog.ImagePixels(metadata.Size)
		if !ok {
			return domain.Usage{}, domain.ErrUnknown
		}
		usage.ImagePixels[i] = pixels
	}
	return usage, nil
}
