package agent

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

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
		if _, err := b.web.search(ctx, g, searchRequest{Query: q}); err == nil {
			t.Fatal("accepted unsafe or oversized query")
		}
	}
	if _, err := b.web.search(ctx, domain.Grant{}, searchRequest{Query: "民国服饰"}); !errors.Is(err, domain.ErrGrant) {
		t.Fatal("scope bypass")
	}
	items, err := b.web.search(ctx, g, searchRequest{Query: "民国服饰"})
	if err != nil || len(items) != 1 || items[0].Raw != "" || calls != 1 {
		t.Fatal(items, err)
	}
	key := items[0].Citation
	if _, err := b.web.fetch(ctx, uuid.New(), key); err == nil {
		t.Fatal("cross run fetch")
	}
	page, err := b.web.fetch(ctx, g.RootRunID, key)
	if err != nil || page[0].Raw != "正文" || calls != 1 {
		t.Fatal("wrong extract")
	}
	b.web.pages[key] = webPage{run: g.RootRunID, expires: time.Now().Add(-time.Minute)}
	if _, err := b.web.fetch(ctx, g.RootRunID, key); err == nil {
		t.Fatal("expired")
	}
}

func TestWebCacheAcrossReplicas(t *testing.T) {
	socket := os.Getenv("GLOWLOOM_TEST_WEB_REDIS_SOCKET")
	if socket == "" {
		t.Skip("isolated Redis unix socket required")
	}
	cache := redis.NewClient(&redis.Options{Network: "unix", Addr: socket})
	defer func() { _ = cache.Close() }()
	ctx := context.Background()
	scope := uuid.New()
	g := domain.Grant{RootRunID: uuid.New(), Scope: domain.Scope{ScopeID: scope}}
	makeReader := func() *webReader {
		return (&Boundary{}).WithPublicSearch("fixture", scope.String()).WithSearchCache(cache).web
	}
	first, second := makeReader(), makeReader()
	var calls int
	transport := webTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		var q map[string]any
		if json.NewDecoder(req.Body).Decode(&q) != nil || q["time_range"] != "week" || q["max_results"] != float64(2) {
			t.Fatal("unexpected filters")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"results":[{"url":"https://example.org/a#one","raw_content":"参考原文"},{"url":"https://example.org/a#two","content":"重复"}]}`))}, nil
	})
	first.client.Transport = transport
	second.client.Transport = transport
	q := searchRequest{Query: "服装史", Recency: "week", Count: 2}
	items, err := first.search(ctx, g, q)
	if err != nil || len(items) != 1 {
		t.Fatal(items, err)
	}
	key := items[0].Citation
	again, err := second.search(ctx, g, q)
	if err != nil || len(again) != 1 || again[0].Citation != key || calls != 1 {
		t.Fatal("search not reused", err)
	}
	page, err := second.fetch(ctx, g.RootRunID, key)
	if err != nil || page[0].Raw != "参考原文" {
		t.Fatal("missing extract", err)
	}
	if _, err := second.fetch(ctx, uuid.New(), key); err == nil {
		t.Fatal("cross-run extract")
	}
	if _, err := second.fetch(ctx, g.RootRunID, "q:private"); err == nil {
		t.Fatal("invalid citation")
	}
}
