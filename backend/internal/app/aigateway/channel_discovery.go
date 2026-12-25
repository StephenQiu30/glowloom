package aigateway

import (
	"context"
	"strings"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	gwcatalog "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	gwmodel "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// ChannelKeys opens only the credential bound to the approved channel.
type ChannelKeys interface {
	UnsealCredential(gwmodel.Credential) (gwmodel.CredentialSecret, error)
}

// ChannelAPIKey uses the same authenticated channel identity for read-only
// model discovery and the subsequent authorized dispatch.
func ChannelAPIKey(keys ChannelKeys, route domain.Route) (string, error) {
	if keys == nil {
		return "", application.ErrNotSent
	}
	secret, err := keys.UnsealCredential(gwmodel.Credential{
		ID:         route.Credential,
		ChannelID:  route.Supplier,
		KeyID:      route.KeyID,
		Ciphertext: route.Ciphertext,
	})
	if err != nil || strings.TrimSpace(secret.APIKey) == "" || strings.ContainsAny(secret.APIKey, "\r\n\x00") {
		return "", application.ErrNotSent
	}
	return secret.APIKey, nil
}

// DiscoverDirectChannel uses the same fenced transport as channel creation.
// It is restricted to the read-only list of the exact approved endpoint.
func DiscoverDirectChannel(keys ChannelKeys, discoverer *gwcatalog.Discoverer) func(context.Context, domain.Route) ([]string, error) {
	return func(ctx context.Context, r domain.Route) ([]string, error) {
		endpoint, ok := application.KeyEndpointFor(r)
		arkApproved := endpoint.Provider == "volcengine_ark" && (r.Protocol == "media" || (r.Protocol == "chat" && r.UpstreamModel == "deepseek-v4-1-flash-261214"))
		if !ok || (endpoint.Provider != "deepseek" && endpoint.Provider != "openai" && !arkApproved) || discoverer == nil {
			return nil, domain.ErrProviderKeyCheckUnsupported
		}
		key, err := ChannelAPIKey(keys, r)
		if err != nil {
			return nil, domain.ErrUnavailable
		}
		raw, err := discoverer.DirectModelList(ctx, endpoint.Provider, r.BaseURL, key)
		if err != nil {
			return nil, domain.ErrUnavailable
		}
		return provider.AccountModelIDs(raw)
	}
}
