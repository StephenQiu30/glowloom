package aigateway_test

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
)

func TestDirectTextCapabilities(t *testing.T) {
	for _, tc := range []struct {
		adapter, base, upstream, protocol string
		supported                         bool
	}{
		{"deepseek", "https://api.deepseek.com", "deepseek-flash", "chat", true},
		{"deepseek", "https://api.deepseek.com", "deepseek-v4-pro", "chat", true},
		{"openai", "https://api.openai.com/v1", "gpt-6-luna", "responses", true},
		{"openai", "https://api.openai.com/v1", "gpt-6-luna", "chat", false},
		{"deepseek", "https://example.org", "deepseek-flash", "chat", false},
		{"deepseek", "https://api.deepseek.com", "unverified", "chat", false},
	} {
		stream, tools := application.DirectTextCapabilities(tc.adapter, tc.base, tc.upstream, tc.protocol)
		if stream != tc.supported || tools != tc.supported {
			t.Errorf("%+v got %v %v", tc, stream, tools)
		}
	}
}
