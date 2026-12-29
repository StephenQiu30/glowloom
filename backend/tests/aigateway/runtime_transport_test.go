package aigateway_test

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
)

func TestComposedWorkerVerifiesTLSForSupplierHost(t *testing.T) {
	const host = "ark.cn-beijing.volces.com"
	cert, roots := mediaTLSCertificate(t)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS.ServerName != host || r.Host != host || r.URL.Path != "/api/v3/models" {
			http.Error(w, "unexpected destination", http.StatusBadRequest)
			return
		}
		_, _ = io.WriteString(w, `{"object":"list","data":[]}`)
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	server.StartTLS()
	t.Cleanup(server.Close)

	// Explicitly inject a test transport. Production constructors must not
	// recover a local supplier connection when the gateway is absent.
	original := http.DefaultTransport
	transport := original.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	transport.Proxy = nil
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		if address != "8.8.8.8:443" {
			return nil, fmt.Errorf("unexpected test address %s", address)
		}
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	t.Cleanup(transport.CloseIdleConnections)
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	require.NoError(t, err)
	worker, err := aigateway.New(nil, config.Config{CredentialKeyID: "fixture", CredentialPrivateKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}))})
	require.NoError(t, err)
	require.Nil(t, worker.Provider, "a missing Agent endpoint must not install a direct generation provider")
	route := domain.Route{Protocol: "chat", BaseURL: "https://" + host + "/api/v3"}
	require.ErrorIs(t, provider.New(worker.Keys, nil).VerifyProviderKey(t.Context(), route, "fixture"), domain.ErrUnavailable)
	client := provider.New(worker.Keys, &http.Client{Transport: transport}).WithLookup(func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
	})
	require.NoError(t, client.VerifyProviderKey(t.Context(), route, "fixture"))
}

func TestNoImplicitGenerationTransport(t *testing.T) {
	client := provider.New(keyFixture{}, nil)
	for _, protocol := range []string{"chat", "responses", "messages", "media", domain.EmbeddingProtocol} {
		_, err := client.Send(t.Context(), application.Dispatch{Route: domain.Route{Protocol: protocol}, Call: domain.Call{Model: domain.Model{Protocol: protocol}}}, nil)
		require.ErrorIs(t, err, application.ErrNotSent)
	}
}
