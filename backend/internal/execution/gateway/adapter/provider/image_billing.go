package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

var openRouterGenerationID = regexp.MustCompile(`^gen-[A-Za-z0-9-]{8,100}$`)

// ReadImageCost only looks up a saved generation on its original route.
func (c *Client) ReadImageCost(ctx context.Context, route domain.Route, id string) (domain.Usage, error) {
	if c.keys == nil || route.Protocol != "media" || route.Purchase.MediaTariff == nil || route.Purchase.MediaTariff.Meter != domain.ReportedImageAmount {
		return domain.Usage{}, domain.ErrUnavailable
	}
	adapter := route.Purchase.MediaTariff.Adapter
	if adapter != "openrouter" || !openRouterGenerationID.MatchString(id) {
		return domain.Usage{}, domain.ErrUnavailable
	}
	secret, err := c.keys.Open(route.KeyID, route.Supplier, route.Credential, route.Ciphertext)
	if err != nil {
		return domain.Usage{}, domain.ErrUnavailable
	}
	defer clear(secret)
	var envelope struct {
		APIKey string `json:"api_key"`
	}
	if err := json.Unmarshal(secret, &envelope); err != nil || envelope.APIKey == "" || strings.ContainsAny(envelope.APIKey, "\r\n\x00") {
		return domain.Usage{}, domain.ErrUnavailable
	}
	request := fenced{client: c, route: route, key: envelope.APIKey, mediaAdapter: adapter}
	amount := readImageCost(ctx, request, id, route.UpstreamModel)
	usage := domain.Usage{ProviderAmount: amount}
	if _, err := route.Purchase.Cost(usage); err != nil {
		return domain.Usage{}, domain.ErrUnknown
	}
	return usage, nil
}

func readImageCost(ctx context.Context, fence fenced, id, model string) json.Number {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if fence.client.reader != nil {
		result, err := fence.client.reader.ReadGateway(ctx, contract.GatewayReadRequest{Kind: "router_cost", BaseURL: strings.TrimRight(fence.route.BaseURL, "/"), APIKey: fence.key, ResourceID: id})
		if err != nil || result.Status != http.StatusOK {
			return ""
		}
		return parseImageCost(bytes.NewReader(result.Payload), id, model)
	}
	if fence.client.injectedTransport == nil {
		return ""
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(fence.route.BaseURL, "/")+"/generation?id="+url.QueryEscape(id), nil)
	if err != nil {
		return ""
	}
	response, err := fence.Do(request)
	if err != nil {
		return ""
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return ""
	}
	return parseImageCost(response.Body, id, model)
}

func parseImageCost(payload io.Reader, id, model string) json.Number {
	var info struct {
		Data struct {
			ID, Model string
			TotalCost json.Number `json:"total_cost"`
		} `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(payload, 64<<10)).Decode(&info) != nil ||
		info.Data.ID != id || info.Data.Model != model {
		return ""
	}
	return info.Data.TotalCost
}
