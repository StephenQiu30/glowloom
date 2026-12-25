package agent

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

type webTransport func(*http.Request) (*http.Response, error)

func (f webTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestWebReaderIsolation(t *testing.T) {
	b := &Boundary{}
	scope := uuid.New()
	b.WithPublicSearch("", "").WithPublicSearch("fixture", "invalid")
	if b.web != nil || len(b.bindings) != 0 {
		t.Fatal("unconfigured tools")
	}
	b.WithPublicSearch("fixture", scope.String())
	if len(b.Capabilities.Tools) != 2 {
		t.Fatal("missing tools")
	}
	g := domain.Grant{RootRunID: uuid.New(), Scope: domain.Scope{ScopeID: scope}}
	calls := 0
	b.web.client.Transport = webTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		var payload map[string]any
		if req.URL.String() != "https://api.tavily.com/search" || req.Header.Get("Authorization") != "Bearer fixture" || json.NewDecoder(req.Body).Decode(&payload) != nil || payload["query"] != "民国服饰" || len(payload) != 4 {
			t.Fatal("unexpected request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"results":[{"url":"file:///tmp/x"},{"url":"https://127.0.0.1/x"},{"url":"https://example.org/doc","title":"服装","content":"摘要","raw_content":"正文"}]}`))}, nil
	})
	ctx := context.Background()
	for _, q := range []string{"sk-secret", "a\nb", strings.Repeat("甲", 257)} {
		if _, err := b.web.search(ctx, g, q); err == nil {
			t.Fatal("accepted unsafe or oversized query")
		}
	}
	if _, err := b.web.search(ctx, domain.Grant{}, "民国服饰"); err != domain.ErrGrant {
		t.Fatal("scope bypass")
	}
	items, err := b.web.search(ctx, g, "民国服饰")
	if err != nil || len(items) != 1 || items[0].Raw != "" || calls != 1 {
		t.Fatal(items, err)
	}
	key := items[0].Citation
	if _, err := b.web.fetch(uuid.New(), key); err == nil {
		t.Fatal("cross run fetch")
	}
	page, err := b.web.fetch(g.RootRunID, key)
	if err != nil || page[0].Raw != "正文" || calls != 1 {
		t.Fatal("wrong extract")
	}
	b.web.pages[key] = webPage{run: g.RootRunID, expires: time.Now().Add(-time.Minute)}
	if _, err := b.web.fetch(g.RootRunID, key); err == nil {
		t.Fatal("expired")
	}
}
