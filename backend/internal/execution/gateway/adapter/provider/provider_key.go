package provider

import (
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

// VerifyProviderKey checks authentication on a provider's official read-only API.
func (c *Client) VerifyProviderKey(ctx context.Context, route domain.Route, key string) error {
	_, err := c.checkProviderKey(ctx, route, key, false)
	return err
}

// DiscoverAccountModels returns only exact IDs from an authenticated model-access listing.
// An authenticated endpoint without model evidence returns an empty result.
func (c *Client) DiscoverAccountModels(ctx context.Context, route domain.Route, key string) ([]string, error) {
	return c.checkProviderKey(ctx, route, key, true)
}

func (c *Client) checkProviderKey(ctx context.Context, route domain.Route, key string, discover bool) ([]string, error) {
	endpoint, ok := application.KeyEndpointFor(route)
	if !ok || key == "" || strings.ContainsAny(key, "\r\n\x00") {
		return nil, domain.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if c.reader != nil {
		return c.readAccount(ctx, endpoint, route.UpstreamModel, key, discover)
	}
	if c.injectedTransport == nil {
		return nil, domain.ErrUnavailable
	}
	route.BaseURL = endpoint.BaseURL
	requestURL := endpoint.BaseURL + endpoint.Path
	if discover && endpoint.Provider == "anthropic" {
		requestURL = endpoint.BaseURL + "/models?limit=1000"
	}
	if endpoint.Provider == "volcengine_speech" {
		if err := c.verifySpeechKey(ctx, route, key, requestURL); err != nil || !discover {
			return nil, err
		}
		// The handshake explicitly requests this resource only.
		return []string{"seed-tts-2.0"}, nil
	}
	method, body := http.MethodGet, ""
	switch endpoint.Provider {
	case "volcengine_motion", "volcengine_avatar":
		method = http.MethodPost
		// Zero is reserved for this read-only lookup, never a real task ID.
		// The provider must acknowledge the lookup with its normal receipt.
		model := catalog.VolcengineMotionModel
		if endpoint.Provider == "volcengine_avatar" {
			model = catalog.VolcengineAvatarModel
		}
		if route.UpstreamModel != model {
			return nil, domain.ErrProviderKeyCheckUnsupported
		}
		body = `{"req_key":"` + model + `","task_id":"0"}`
	}
	var payload io.Reader
	if body != "" {
		payload = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, requestURL, payload)
	if err != nil {
		return nil, domain.ErrUnavailable
	}
	resp, err := (fenced{client: c, route: route, key: key}).Do(req)
	if err != nil {
		return nil, domain.ErrUnavailable
	}
	defer func() { _ = resp.Body.Close() }()
	if err := keyCheckStatus(resp.StatusCode, http.StatusOK); err != nil {
		return nil, err
	}
	const maxResponse = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(raw) > maxResponse {
		return nil, domain.ErrUnavailable
	}
	if err := readKeyResponse(endpoint.Provider, raw); err != nil {
		return nil, err
	}
	// Billing, task history and public catalogues only prove account authentication.
	if !discover {
		return nil, nil
	}
	switch endpoint.Provider {
	case "openrouter":
		// Only the authenticated user-filtered list can supply account models.
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.BaseURL+"/models/user", nil)
		if err != nil {
			return nil, domain.ErrUnavailable
		}
		listing, err := (fenced{client: c, route: route, key: key}).Do(req)
		if err != nil {
			return nil, domain.ErrUnavailable
		}
		defer func() { _ = listing.Body.Close() }()
		if err := keyCheckStatus(listing.StatusCode, http.StatusOK); err != nil {
			return nil, err
		}
		const maxListing = 16 << 20
		raw, err = io.ReadAll(io.LimitReader(listing.Body, maxListing+1))
		if err != nil || len(raw) > maxListing {
			return nil, domain.ErrUnavailable
		}
	case "openai", "deepseek", "anthropic", "volcengine_ark":
	default:
		return nil, nil
	}
	return AccountModelIDs(raw)
}

// Only the catalogue-owned base and exact non-generating operation are sent.
// The existing validators decide what the provider actually proved.
func (c *Client) readAccount(ctx context.Context, endpoint application.KeyEndpoint, model, key string, discover bool) ([]string, error) {
	kind := "models"
	success := http.StatusOK
	switch endpoint.Provider {
	case "volcengine_speech":
		kind = "speech_access"
		success = http.StatusSwitchingProtocols
	case "volcengine_motion":
		if model != catalog.VolcengineMotionModel {
			return nil, domain.ErrProviderKeyCheckUnsupported
		}
		kind = "motion_access"
	case "volcengine_avatar":
		if model != catalog.VolcengineAvatarModel {
			return nil, domain.ErrProviderKeyCheckUnsupported
		}
		kind = "avatar_access"
	case "anthropic":
		kind = "anthropic_access"
		if discover {
			kind = "anthropic_models"
		}
	case "openrouter":
		kind = "router_key"
	case "byteplus":
		kind = "byteplus_history"
	case "openai", "deepseek", "volcengine_ark":
	default:
		return nil, domain.ErrProviderKeyCheckUnsupported
	}
	read := func(op string) ([]byte, error) {
		reply, err := c.reader.ReadGateway(ctx, contract.GatewayReadRequest{Kind: op, BaseURL: endpoint.BaseURL, APIKey: key})
		if err != nil {
			return nil, domain.ErrUnavailable
		}
		if err = keyCheckStatus(reply.Status, success); err != nil {
			return nil, err
		}
		return reply.Payload, nil
	}
	raw, err := read(kind)
	if err != nil {
		return nil, err
	}
	if kind == "speech_access" {
		if discover {
			return []string{"seed-tts-2.0"}, nil
		}
		return nil, nil
	}
	if err = readKeyResponse(endpoint.Provider, raw); err != nil || !discover {
		return nil, err
	}
	switch kind {
	case "router_key":
		raw, err = read("router_models")
		if err != nil {
			return nil, err
		}
	case "models", "anthropic_models":
	default:
		return nil, nil
	}
	return AccountModelIDs(raw)
}

// AccountModelIDs accepts only the provider's exact data[].id fields.
func AccountModelIDs(raw []byte) ([]string, error) {
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil || list.Data == nil {
		return nil, domain.ErrUnavailable
	}
	models := make([]string, 0, len(list.Data))
	for _, item := range list.Data {
		if item.ID != "" && len(item.ID) <= 512 {
			models = append(models, item.ID)
		}
	}
	slices.Sort(models)
	return slices.Compact(models), nil
}

func keyCheckStatus(status, success int) error {
	switch status {
	case http.StatusUnauthorized:
		return domain.ErrProviderKeyRejected
	case http.StatusForbidden:
		return domain.ErrProviderKeyScope
	case success:
		return nil
	default:
		return domain.ErrUnavailable
	}
}

// verifySpeechKey performs only the authenticated HTTP Upgrade. No WebSocket
// frames, synthesis session or text are sent, even after a successful upgrade.
func (c *Client) verifySpeechKey(ctx context.Context, route domain.Route, key, requestURL string) error {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return domain.ErrUnavailable
	}
	websocketKey := base64.StdEncoding.EncodeToString(nonce[:])
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
	if err != nil {
		return domain.ErrUnavailable
	}
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Sec-WebSocket-Key", websocketKey)
	req.Header.Set("Sec-WebSocket-Version", "13")
	req.Header.Set("X-Api-Resource-Id", "seed-tts-2.0")
	req.Header.Set("X-Api-Connect-Id", uuid.NewString())
	resp, err := (fenced{client: c, route: route, key: key, speechKeyHandshake: true}).Do(req)
	if err != nil {
		return domain.ErrUnavailable
	}
	defer func() { _ = resp.Body.Close() }()
	if err := keyCheckStatus(resp.StatusCode, http.StatusSwitchingProtocols); err != nil {
		return err
	}
	// RFC 6455 requires SHA-1 for this public protocol echo, not for authentication.
	accept := sha1.Sum([]byte(websocketKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	if !strings.EqualFold(resp.Header.Get("Upgrade"), "websocket") ||
		resp.Header.Get("Sec-WebSocket-Accept") != base64.StdEncoding.EncodeToString(accept[:]) {
		return domain.ErrUnavailable
	}
	for token := range strings.SplitSeq(resp.Header.Get("Connection"), ",") {
		if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
			return nil
		}
	}
	return domain.ErrUnavailable
}

func readKeyResponse(provider string, raw []byte) error {
	switch provider {
	case "volcengine_motion", "volcengine_avatar":
		var lookup struct {
			Code      int    `json:"code"`
			RequestID string `json:"request_id"`
			Data      struct {
				Status string `json:"status"`
			} `json:"data"`
		}
		if json.Unmarshal(raw, &lookup) == nil && lookup.RequestID != "" {
			if lookup.Code == 50400 {
				return domain.ErrProviderKeyScope
			}
			if lookup.Code == 10000 && lookup.Data.Status == "not_found" {
				return nil
			}
		}
	case "openrouter":
		var key struct {
			Data struct {
				Label        string `json:"label"`
				Management   bool   `json:"is_management_key"`
				Provisioning bool   `json:"is_provisioning_key"`
			} `json:"data"`
		}
		if json.Unmarshal(raw, &key) == nil && key.Data.Label != "" {
			if key.Data.Management || key.Data.Provisioning {
				return domain.ErrProviderKeyScope
			}
			return nil
		}
	case "byteplus":
		var tasks struct {
			Items []json.RawMessage `json:"items"`
			Total *int              `json:"total"`
		}
		if json.Unmarshal(raw, &tasks) == nil && tasks.Items != nil && tasks.Total != nil {
			return nil
		}
	default:
		var list struct {
			Object string            `json:"object"`
			Data   []json.RawMessage `json:"data"`
		}
		if json.Unmarshal(raw, &list) == nil && list.Data != nil &&
			(list.Object == "list" || (provider == "anthropic" || provider == "volcengine_ark") && list.Object == "") {
			return nil
		}
	}
	return domain.ErrUnavailable
}

// DiscoverStoredModels repeats a read-only check using the original sealed account identity.
func (c *Client) DiscoverStoredModels(ctx context.Context, r domain.Route) ([]string, error) {
	if c.keys == nil {
		return nil, domain.ErrUnavailable
	}
	raw, err := c.keys.Open(r.KeyID, r.Supplier, r.Credential, r.Ciphertext)
	if err != nil {
		return nil, domain.ErrUnavailable
	}
	defer clear(raw)
	var envelope struct {
		APIKey string `json:"api_key"`
	}
	if json.Unmarshal(raw, &envelope) != nil {
		return nil, domain.ErrInvalid
	}
	return c.DiscoverAccountModels(ctx, r, envelope.APIKey)
}
