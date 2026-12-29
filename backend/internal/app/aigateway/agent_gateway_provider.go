package aigateway

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// AgentGatewayTransport is the minimal HTTP+SSE transport contract consumed by AgentGatewayProvider.
type AgentGatewayTransport interface {
	SelectChannel(context.Context, *contract.GatewaySelectionRequest) (*contract.GatewaySelectionResponse, error)
	GenerateEmbedding(context.Context, *contract.GatewayEmbeddingRequest) (*contract.GatewayEmbeddingResponse, error)
	GenerateText(ctx context.Context, req *contract.GatewayTextRequest) (*contract.GatewayTextResponse, error)
	StreamText(ctx context.Context, req *contract.GatewayTextRequest, onFrame func(*contract.GatewayStreamFrame) error) error
}

var _ AgentGatewayTransport = (*runtimeclient.GatewayClient)(nil)

// AgentGatewayProvider delegates synchronous text protocols (chat, responses, messages)
// to the standalone AI Gateway runtime, with Go handling billing admission,
// media settlement, and async tasks.
type AgentGatewayProvider struct {
	channelKeys ChannelKeys
	gateway     AgentGatewayTransport
	keys        provider.Keys
	media       application.Provider
}

// NewAgentGatewayProvider delegates text and vector requests to the Agent gateway.
func NewAgentGatewayProvider(gateway AgentGatewayTransport, keys provider.Keys, media application.Provider) *AgentGatewayProvider {
	return &AgentGatewayProvider{
		gateway: gateway,
		keys:    keys,
		media:   media,
	}
}

var _ application.Provider = (*AgentGatewayProvider)(nil)

// WithChannelKeys binds the logical-channel keyring separately from older
// RSA-encrypted credentials. No cross-format key fallback is allowed.
func (p *AgentGatewayProvider) WithChannelKeys(keys ChannelKeys) *AgentGatewayProvider {
	p.channelKeys = keys
	return p
}

func (p *AgentGatewayProvider) apiKey(d application.Dispatch) (string, error) {
	if d.Call.Model.Release == nil {
		if p.keys == nil {
			return "", application.ErrNotSent
		}
		return unsealRouteAPIKey(p.keys, d.Route)
	}
	return ChannelAPIKey(p.channelKeys, d.Route)
}

// ReadImageCost retrieves the original media bill through the Go provider.
func (p *AgentGatewayProvider) ReadImageCost(ctx context.Context, route domain.Route, reference string) (domain.Usage, error) {
	if reader, ok := p.media.(imageCostReader); ok {
		return reader.ReadImageCost(ctx, route, reference)
	}
	return domain.Usage{}, domain.ErrUnavailable
}

// Send executes one committed dispatch attempt via Agent AiRuntimeGateway for text protocols.
func (p *AgentGatewayProvider) Send(ctx context.Context, d application.Dispatch, emit func(json.RawMessage) error) (domain.Receipt, error) {
	if p == nil {
		return domain.Receipt{}, domain.ErrUnavailable
	}
	if d.Route.Protocol == "media" {
		if p.media == nil {
			return domain.Receipt{}, domain.ErrUnavailable
		}
		if release := d.Call.Model.Release; release != nil {
			sender, ok := p.media.(interface {
				SendReleasedMedia(context.Context, application.Dispatch, string) (domain.Receipt, error)
			})
			if !ok || d.PollTask == "" && (!d.Call.Deadline.After(time.Now()) || !d.Call.Deadline.Before(release.ValidUntil)) {
				return domain.Receipt{}, application.ErrNotSent
			}
			key, err := p.apiKey(d)
			if err != nil {
				if d.PollTask != "" {
					return domain.Receipt{}, domain.ErrUnknown
				}
				return domain.Receipt{}, err
			}
			return sender.SendReleasedMedia(ctx, d, key)
		}
		return p.media.Send(ctx, d, emit)
	}
	if p.gateway == nil || d.Route.Protocol != d.Call.Model.Protocol {
		return domain.Receipt{}, application.ErrNotSent
	}
	startedAt := time.Now().UTC()
	if release := d.Call.Model.Release; release != nil && (!d.Call.Deadline.After(startedAt) || !d.Call.Deadline.Before(release.ValidUntil)) {
		return domain.Receipt{}, application.ErrNotSent
	}
	if plan := d.Pool; plan != nil {
		if d.Call.Origin != "sdk" || d.Call.Run == uuid.Nil || d.Call.Model.Release == nil || plan.Authority == nil || len(plan.Candidates) == 0 {
			return domain.Receipt{}, application.ErrNotSent
		}
		req, err := buildGatewayTextRequest(d, "", startedAt)
		if err != nil {
			return domain.Receipt{}, application.ErrNotSent
		}
		req.Approval = &contract.GatewaySDKApproval{IntegrationID: d.Call.Run.String(), SnapshotHash: plan.SnapshotHash, Strategy: plan.Strategy, MaxAttempts: plan.MaxAttempts}
		req.Candidates = make([]*contract.GatewayCandidateChannel, 0, len(plan.Candidates))
		for _, candidate := range plan.Candidates {
			req.Candidates = append(req.Candidates, wireGatewayMember(d.Call.Model, candidate))
		}
		if d.Call.Stream {
			return p.sendStreaming(ctx, d, req, emit, startedAt)
		}
		return p.sendUnary(ctx, d, req, startedAt)
	}
	if !d.Route.Purchase.AvailableAt(startedAt) || !d.Route.Purchase.AvailableAt(d.Call.Deadline) {
		return domain.Receipt{}, application.ErrNotSent
	}

	apiKey, err := p.apiKey(d)
	if err != nil {
		return domain.Receipt{}, application.ErrNotSent
	}

	if d.Route.Protocol == domain.EmbeddingProtocol {
		return p.embed(ctx, d, apiKey)
	}
	req, err := buildGatewayTextRequest(d, apiKey, startedAt)
	if err != nil {
		return domain.Receipt{}, application.ErrNotSent
	}

	if !d.Call.Stream {
		return p.sendUnary(ctx, d, req, startedAt)
	}
	return p.sendStreaming(ctx, d, req, emit, startedAt)
}

func (p *AgentGatewayProvider) sendUnary(ctx context.Context, d application.Dispatch, req *contract.GatewayTextRequest, startedAt time.Time) (domain.Receipt, error) {
	resp, err := p.gateway.GenerateText(ctx, req)
	if err != nil {
		return domain.Receipt{}, err
	}
	if d.Call.Model.Release != nil && len(resp.GetToolCalls()) > 0 {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt, err := billedTextReceipt(ctx, d, resp, startedAt)
	if err != nil {
		return domain.Receipt{}, err
	}
	body, err := synthesizeNativeResponseBody(
		d.Route.Protocol,
		d.Route.UpstreamModel,
		d.Call.ID,
		resp.GetProviderRequestID(),
		resp.GetText(),
		resp.GetFinishReason(),
		resp.GetToolCalls(),
		receipt.Usage,
	)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt.Body = body
	return receipt, nil
}

func (p *AgentGatewayProvider) sendStreaming(ctx context.Context, d application.Dispatch, req *contract.GatewayTextRequest, emit func(json.RawMessage) error, startedAt time.Time) (domain.Receipt, error) {
	var (
		textBuilder strings.Builder
		toolCalls   []*contract.GatewayToolCall
		events      []json.RawMessage
		finishFrame *contract.GatewayStreamFrame
	)
	streamID := "gw-" + d.Call.ID.String()

	emitEvent := func(ev provider.Event) error {
		encoded, err := json.Marshal(ev)
		if err != nil {
			return err
		}
		events = append(events, encoded)
		if emit != nil {
			return emit(encoded)
		}
		return nil
	}

	err := p.gateway.StreamText(ctx, req, func(frame *contract.GatewayStreamFrame) error {
		if finishFrame != nil {
			return domain.ErrUnknown
		}
		switch frame.GetFrameType() {
		case "text_delta":
			delta := frame.GetTextDelta()
			if delta == "" {
				return nil
			}
			textBuilder.WriteString(delta)
			ev, ok := buildStreamDeltaEvent(d.Route.Protocol, streamID, d.Route.UpstreamModel, delta)
			if ok {
				return emitEvent(ev)
			}
		case "tool_call":
			if d.Call.Model.Release != nil {
				return domain.ErrUnknown
			}
			if tc := frame.GetToolCall(); tc != nil {
				toolCalls = append(toolCalls, tc)
			}
		case "finish":
			finishFrame = frame
		}
		return nil
	})
	if err != nil {
		return domain.Receipt{}, err
	}
	if finishFrame == nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	receipt, err := billedTextReceipt(ctx, d, finishFrame, startedAt)
	if err != nil {
		return domain.Receipt{}, err
	}
	body, err := synthesizeNativeResponseBody(
		d.Route.Protocol,
		d.Route.UpstreamModel,
		d.Call.ID,
		receipt.UpstreamID,
		textBuilder.String(),
		finishFrame.GetFinishReason(),
		toolCalls,
		receipt.Usage,
	)
	if err != nil {
		return domain.Receipt{}, domain.ErrUnknown
	}
	for _, terminal := range buildStreamTerminalEvents(d.Route.Protocol, streamID, d.Route.UpstreamModel, finishFrame.GetFinishReason(), body, receipt.Usage) {
		if err := emitEvent(terminal); err != nil {
			return domain.Receipt{}, domain.ErrUnknown
		}
	}
	receipt.Body, receipt.Events = body, events
	return receipt, nil
}

// SelectChannel never sends credentials during scheduling. Only the committed attempt opens one key.
func (p *AgentGatewayProvider) SelectChannel(ctx context.Context, routes []domain.Route) (uuid.UUID, error) {
	if p == nil || p.gateway == nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	req := &contract.GatewaySelectionRequest{}
	for _, r := range routes {
		req.Candidates = append(req.Candidates, buildGatewayCandidateProto(r, "", r.MaxConcurrency, r.RPMLimit, false))
	}
	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	response, err := p.gateway.SelectChannel(bounded, req)
	if err != nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	id, err := uuid.Parse(response.GetChannelID())
	if err != nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	return id, nil
}
