package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/providerhttp"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// MediaGateway delegates a single validated media operation to the Agent.
type MediaGateway interface {
	GenerateMedia(context.Context, *contract.GatewayMediaRequest) (*contract.GatewayMediaChunk, error)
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
	dispatch          *contract.GatewayMediaDispatch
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
	base := strings.TrimRight(t.fence.route.BaseURL, "/")
	if base == "" {
		return false
	}
	switch t.fence.mediaAdapter {
	case "openai":
		return r.URL.String() == base+"/images/generations"
	case "volcengine_ark":
		return t.callMode != "image_layers" && r.URL.String() == base+"/images/generations"
	case "openrouter":
		return r.URL.String() == base+"/images"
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
		req := &contract.GatewayMediaRequest{Adapter: t.fence.mediaAdapter, BaseURL: t.fence.route.BaseURL, APIKey: t.fence.key, Payload: payload, TimeoutMs: 180000, Operation: t.operation, TaskID: t.taskID, ModelID: t.fence.route.UpstreamModel, RequestID: r.Header.Get("X-Api-Request-Id")}
		rte := t.fence.route
		req.Channel = &contract.GatewayCandidateChannel{ChannelID: rte.ID.String(), RouteID: rte.ID.String(), CredentialID: rte.Credential.String(), ProviderID: rte.Supplier.String(), CredentialVersion: rte.Credential.String() + ":" + rte.KeyID, QuotaGroupID: rte.Group, MaxConcurrency: rte.MaxConcurrency, RpmLimit: rte.RPMLimit}
		if t.dispatch != nil {
			req.Dispatch = t.dispatch
			req.Channel.UpstreamModelID = rte.UpstreamModel
			req.Channel.PurchaseRevision = strconv.FormatInt(rte.PurchaseVersion, 10)
			req.Channel.BaseURL = rte.BaseURL
			req.Channel.Protocol = "ark_" + strings.TrimSuffix(t.operation, ".generate")
		}
		// Agent binds a published submission to its approved attempt before
		// acquiring quota. This internal ID is independent of provider headers.
		// Polls must retain their own lookup identity.
		if t.dispatch != nil && t.taskID == "" {
			req.RequestID = t.dispatch.AttemptID
		} else if t.fence.clientRequestID != "" {
			req.RequestID = t.fence.clientRequestID
		}
		if !t.useSDK(r) {
			path := r.URL.RequestURI()
			req.NativePath = &path
			if t.fence.mediaAdapter == "volcengine_music" {
				req.APIKey = ""
				req.Channel.ExtraHeaders = map[string]string{}
				for _, k := range []string{"Authorization", "X-Date", "X-Content-Sha256"} {
					req.Channel.ExtraHeaders[k] = r.Header.Get(k)
				}
			}
		}
		reply, err := t.fence.client.mediaGateway.GenerateMedia(r.Context(), req)
		if errors.Is(err, application.ErrNotSent) && t.taskID == "" {
			t.notSent.Store(true)
			return nil, application.ErrNotSent
		}
		if err != nil || reply == nil || reply.HTTPStatus < 200 || reply.HTTPStatus > 599 ||
			t.dispatch != nil && (reply.GetDispatchID() != t.dispatch.RequestID || reply.GetAttemptID() != t.dispatch.AttemptID) {
			return nil, domain.ErrUnknown
		}
		header := make(http.Header)
		if operation.ValidProviderRequestID(reply.RequestID) {
			header.Set("X-Request-Id", reply.RequestID)
		}
		header.Set("Content-Type", reply.ContentType)
		return &http.Response{StatusCode: int(reply.HTTPStatus), Header: header, Body: io.NopCloser(bytes.NewReader(reply.Data)), Request: r}, nil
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

// MediaBinding identifies a published submission and its read-only lookups.
func MediaBinding(d application.Dispatch) *contract.GatewayMediaDispatch {
	if d.Call.Model.Release == nil {
		return nil
	}
	return &contract.GatewayMediaDispatch{
		Identity:  &contract.Identity{ActorID: d.Call.Actor.String(), OrgID: d.OrgID.String(), ScopeID: d.Call.Scope.String(), ProjectID: d.Call.Project.String()},
		RequestID: d.Call.ID.String(), AttemptID: d.Attempt.String(), ModelReleaseID: d.Call.Model.Release.ID.String(), ModelKey: d.Call.Model.Name,
	}
}

// SendReleasedMedia requires the authenticated Agent transport and the
// single credential unsealed by the same release boundary as text.
func (c *Client) SendReleasedMedia(ctx context.Context, d application.Dispatch, key string) (domain.Receipt, error) {
	if c.mediaGateway == nil || key == "" || d.Call.Model.Release == nil || d.Route.Protocol != "media" || d.Call.Model.Protocol != "media" ||
		d.Route.UpstreamModel != d.Call.Model.Release.ResponseModel || d.Route.ModelID != d.Call.Model.ID {
		return domain.Receipt{}, mediaPreflightError(d)
	}
	return c.sendMedia(ctx, d, key)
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
	transport := &mediaTransport{operation: model.Capability, taskID: d.PollTask, fence: fenced{client: c, route: d.Route, key: key, mediaAdapter: config.AdapterKey, clientRequestID: arkClientRequestID(d, config.AdapterKey)}}
	if model.Release != nil {
		transport.dispatch = MediaBinding(d)
	}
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
		result, err = driver.Submit(ctx, input, key)
		if transport.calls.Load() == 0 || transport.notSent.Load() {
			return domain.Receipt{}, application.ErrNotSent
		}
	}
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt, err := mediaReceipt(d, result)
	if err == nil && transport.dispatch != nil {
		receipt.AgentDispatchID, receipt.AgentAttemptID = transport.dispatch.RequestID, transport.dispatch.AttemptID
	}
	return receipt, err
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
	if config.AdapterKey == "volcengine_ark" && catalog.UsesAdaptiveSeedanceGeometry(d.Route.UpstreamModel) && in.Capability == "video.generate" &&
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
		model := d.Call.Model
		if model.VideoMetering != nil || model.Price.MediaTariff != nil && model.Price.MediaTariff.Meter == domain.ArkImagePixels {
			var intent domain.MediaInput
			if json.Unmarshal(d.Call.Raw, &intent) != nil {
				return receipt, domain.ErrUnknown
			}
			receipt.Usage, err = application.MeterArkMedia(model, intent, result)
			if err != nil {
				receipt.PurchasePending = true
				return receipt, nil
			}
		}
		if tariff := d.Call.Model.Price.MediaTariff; tariff != nil {
			if tariff.UsesAuthorizedCeiling() {
				usage, actualErr := domain.ImageUsage(tariff.Meter, result.Usage)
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
