package aigateway

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

type directoryKeys struct{}

func (directoryKeys) UnsealCredential(model.Credential) (model.CredentialSecret, error) {
	return model.CredentialSecret{APIKey: "fixture"}, nil
}

type directoryTransport func(*http.Request) (*http.Response, error)

func (f directoryTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestDirectOpenAIReadOnlyDirectory(t *testing.T) {
	client := adapter.NewFencedClient(false)
	calls := 0
	client.OverrideTransport = directoryTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Method != "GET" || r.URL.String() != "https://api.openai.com/v1/models" || r.Header.Get("Authorization") != "Bearer fixture" {
			t.Fatal("unexpected directory request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"data":[{"id":"gpt-6-luna"}]}`)), Header: make(http.Header)}, nil
	})
	discover := DiscoverDirectChannel(directoryKeys{}, &catalog.Discoverer{Client: client})
	r := domain.Route{Protocol: "chat", BaseURL: "https://api.openai.com/v1", UpstreamModel: "gpt-6-luna"}
	ids, err := discover(context.Background(), r)
	if err != nil || len(ids) != 1 || ids[0] != r.UpstreamModel {
		t.Fatal(ids, err)
	}
	r.BaseURL = "https://example.invalid/v1"
	if _, err = discover(t.Context(), r); !errors.Is(err, domain.ErrProviderKeyCheckUnsupported) || calls != 1 {
		t.Fatal(calls, err)
	}
}
