package adapter_test

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

func TestFencedClientBlocksPrivateNetworkWhenDisallowed(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	client := adapter.NewFencedClient(false)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/v1/models", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := client.Do(req, false)
	if resp != nil {
		_ = resp.Body.Close()
	}
	var upErr *adapter.UpstreamError
	if !errors.As(err, &upErr) || !upErr.DefinitelyPreSend || !errors.Is(upErr.Cause, model.ErrInvalid) {
		t.Fatalf("expected pre-send ErrInvalid for http loopback when allowPrivate=false, got %v", err)
	}
}

func TestFencedClientAllowsLoopbackWhenPermittedAndClassifiesErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Retry-After", "5")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"rate_limited"}`))
	}))
	defer srv.Close()

	client := adapter.NewFencedClient(true)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/v1/models", nil)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	resp, err := client.Do(req, true)
	if err != nil {
		t.Fatalf("expected loopback request to succeed with allowPrivate=true, got %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	upErr := adapter.ClassifyHTTPStatus(resp, `{"error":"rate_limited"}`)
	if upErr.FailureCode != "upstream_429" || !upErr.DefinitelyPreSend || upErr.RetryAfter.Seconds() != 5 {
		t.Fatalf("unexpected classified error: %+v", upErr)
	}
}
