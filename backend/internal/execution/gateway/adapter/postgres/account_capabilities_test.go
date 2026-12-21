package postgres

import "testing"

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
		var p accountPreset
		p.Adapter, p.BaseURL, p.Upstream, p.Capability = tc.adapter, tc.base, tc.upstream, "text.generate"
		stream, tools := p.textCapabilities(tc.protocol)
		if stream != tc.supported || tools != tc.supported {
			t.Errorf("%+v got %v %v", tc, stream, tools)
		}
	}
}
