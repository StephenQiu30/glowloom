package app_test

import (
	"errors"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func TestResolveWorkerQueuesPreservesCombinedRoleSelection(t *testing.T) {
	for _, test := range []struct {
		name  string
		value string
		cfg   config.Config
		want  string
	}{
		{name: "without signing capability", value: "auto", want: "flow,media"},
		{name: "with inline key", value: "auto", cfg: config.Config{CredentialPrivateKeyPEM: "configured-key"}, want: "flow,media,provider"},
		{name: "gateway settlement without signing key", value: "auto", cfg: config.Config{AIGatewayOrigin: "http://ai-gateway:4420"}, want: "flow,media,provider"},
		{name: "gateway and signing key share one provider queue", value: "auto", cfg: config.Config{AIGatewayOrigin: "http://ai-gateway:4420", CredentialPrivateKeyPEM: "configured-key"}, want: "flow,media,provider"},
		{name: "blank gateway origin", value: "auto", cfg: config.Config{AIGatewayOrigin: "  "}, want: "flow,media"},
		{name: "gateway respects explicit worker selection", value: "media", cfg: config.Config{AIGatewayOrigin: "http://ai-gateway:4420"}, want: "media"},
		{name: "blank key is not capability", value: "auto", cfg: config.Config{CredentialPrivateKeyPEM: "  "}, want: "flow,media"},
		{name: "old worker default", want: "flow"},
		{name: "explicit queues are canonical", value: "media,flow", want: "flow,media"},
		{name: "explicit provider is not silently removed", value: "provider", want: "provider"},
		{name: "provider explicit", value: "provider", want: "provider"},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := app.ResolveWorkerQueues(test.value, test.cfg)
			if err != nil || got != test.want {
				t.Fatalf("ResolveWorkerQueues(%q) = %q, %v; want %q", test.value, got, err, test.want)
			}
		})
	}
}

func TestResolveWorkerQueuesRejectsMixedOrDuplicateSelection(t *testing.T) {
	for _, value := range []string{"auto,media", "media,auto", "auto,auto", "flow,flow", "unknown"} {
		if _, err := app.ResolveWorkerQueues(value, config.Config{}); !errors.Is(err, app.ErrRoleNotAvailable) {
			t.Errorf("ResolveWorkerQueues(%q) error = %v, want unavailable", value, err)
		}
	}
}
