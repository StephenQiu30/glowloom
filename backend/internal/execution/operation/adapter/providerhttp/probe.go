package providerhttp

import (
	"context"

	catalogapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	catalogdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
)

// Probe performs read-only authentication and discovery; it cannot generate output.
func (c *Client) Probe(ctx context.Context, config catalogdomain.ProviderConfig, key string) catalogapp.ProbeResult {
	driver, ok := c.drivers[config.AdapterKey]
	if !ok {
		return catalogapp.ProbeResult{Auth: "unknown", Adapter: "unsupported", Discovery: "unsupported", Candidates: []catalogapp.ModelCandidate{}}
	}
	return driver.Probe(ctx, c, config, key)
}
