package application

import (
	"net/url"
	"strings"
)

// DirectTextCapabilities derives default streaming and tool support from the
// adapter and protocol rather than hardcoding specific vendor URLs or model IDs.
func DirectTextCapabilities(adapter, baseURL, upstream, protocol string) (stream, tools bool) {
	if strings.TrimSpace(upstream) == "" {
		return false, false
	}
	u, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return false, false
	}
	switch {
	case adapter == "openai" && protocol == "responses":
		return true, true
	case adapter == "anthropic" && protocol == "messages":
		return true, true
	case protocol == "chat" && (adapter == "deepseek" || adapter == "volcengine_ark" || adapter == "openrouter" || adapter == "google" || adapter == "compatible"):
		return true, true
	}
	return false, false
}
