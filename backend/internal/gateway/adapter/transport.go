// Package adapter provides the unified, SSRF-fenced full-modality protocol execution
// layer for Glowloom's AI Gateway (text, embeddings, image, video, and audio).
package adapter

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpclient"
)

// MaxResponseBytes caps upstream HTTP response bodies at 64 MiB (aligned with media drivers).
const MaxResponseBytes = 64 << 20

// FencedClient executes single-shot, zero-retry, SSRF-fenced HTTP/1.1 requests.
type FencedClient struct {
	AllowPrivateNetwork bool
	DefaultTimeout      time.Duration
	// OverrideTransport is used only by unit tests to inject httptest transports.
	OverrideTransport http.RoundTripper
}

// NewFencedClient constructs a production SSRF-fenced client.
func NewFencedClient(allowPrivate bool) *FencedClient {
	return &FencedClient{
		AllowPrivateNetwork: allowPrivate,
		DefaultTimeout:      180 * time.Second,
	}
}

// UpstreamError classifies HTTP/transport failures with Retry-After and pre-send certainty.
type UpstreamError struct {
	StatusCode        int
	Body              string
	RetryAfter        time.Duration
	DefinitelyPreSend bool
	FailureCode       string
	Cause             error
}

func (e *UpstreamError) Error() string {
	if e.StatusCode > 0 {
		msg := strings.TrimSpace(e.Body)
		if len(msg) > 240 {
			msg = msg[:240] + "..."
		}
		if msg != "" {
			return fmt.Sprintf("upstream HTTP %d: %s", e.StatusCode, msg)
		}
		return fmt.Sprintf("upstream HTTP %d", e.StatusCode)
	}
	if e.Cause != nil {
		return e.Cause.Error()
	}
	return e.FailureCode
}

func (e *UpstreamError) Unwrap() error {
	if e.DefinitelyPreSend {
		return model.ErrPreSendRejected
	}
	return e.Cause
}

// ValidateTargetURL checks scheme and host policy before any outbound dial.
func ValidateTargetURL(rawURL string, allowPrivate bool) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid url: %w", model.ErrInvalid, err)
	}
	if u.User != nil {
		return nil, fmt.Errorf("%w: url must not contain userinfo", model.ErrInvalid)
	}
	scheme := strings.ToLower(u.Scheme)
	if !allowPrivate && scheme != "https" {
		return nil, fmt.Errorf("%w: only https endpoints are allowed", model.ErrInvalid)
	}
	if allowPrivate && scheme != "https" && scheme != "http" {
		return nil, fmt.Errorf("%w: invalid url scheme %q", model.ErrInvalid, scheme)
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" {
		return nil, fmt.Errorf("%w: missing url host", model.ErrInvalid)
	}
	return u, nil
}

// Do executes a single HTTP request with DNS pinning, SSRF blocking, no redirects,
// and pre-connect failure tracking so callers know whether failover is strictly safe.
func (c *FencedClient) Do(req *http.Request, allowPrivate bool) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_request", Cause: model.ErrInvalid}
	}
	effectivePrivate := allowPrivate || c.AllowPrivateNetwork
	u, err := ValidateTargetURL(req.URL.String(), effectivePrivate)
	if err != nil {
		return nil, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_endpoint", Cause: err}
	}

	var gotConn atomic.Bool
	trace := &httptrace.ClientTrace{
		GotConn: func(_ httptrace.GotConnInfo) {
			gotConn.Store(true)
		},
	}
	outReq := req.Clone(httptrace.WithClientTrace(req.Context(), trace))

	var transport http.RoundTripper
	if c.OverrideTransport != nil {
		transport = c.OverrideTransport
	} else {
		host := u.Hostname()
		port := u.Port()
		if port == "" {
			if strings.EqualFold(u.Scheme, "https") {
				port = "443"
			} else {
				port = "80"
			}
		}
		pinnedIP, resolveErr := resolveAndCheckIP(req.Context(), host, effectivePrivate)
		if resolveErr != nil {
			return nil, &UpstreamError{DefinitelyPreSend: true, FailureCode: "ssrf_or_dns_blocked", Cause: resolveErr}
		}
		dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: -1}
		targetAddr := net.JoinHostPort(pinnedIP.String(), port)
		transport = &http.Transport{
			Proxy:                 nil,
			DisableKeepAlives:     true,
			ForceAttemptHTTP2:     false,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 0,
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
				ServerName: host,
			},
			DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, network, targetAddr)
			},
		}
	}

	client := &http.Client{
		Transport: transport,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	resp, err := client.Do(outReq)
	if err != nil {
		preSend := !gotConn.Load()
		code := "transport_unknown"
		if preSend {
			code = "dial_failed"
		}
		return nil, &UpstreamError{
			DefinitelyPreSend: preSend,
			FailureCode:       code,
			Cause:             err,
		}
	}
	resp.Body = &boundedReadCloser{rc: resp.Body, left: MaxResponseBytes}
	return resp, nil
}

// ClassifyHTTPStatus translates a non-2xx upstream HTTP response into an UpstreamError.
func ClassifyHTTPStatus(resp *http.Response, bodySnippet string) *UpstreamError {
	status := resp.StatusCode
	retryAfter := ParseRetryAfter(resp.Header.Get("Retry-After"))
	// 401/403/404/405/429 before any stream chunk or task ID are explicit pre-execution rejections.
	preSend := status == http.StatusUnauthorized ||
		status == http.StatusForbidden ||
		status == http.StatusNotFound ||
		status == http.StatusMethodNotAllowed ||
		status == http.StatusTooManyRequests
	return &UpstreamError{
		StatusCode:        status,
		Body:              bodySnippet,
		RetryAfter:        retryAfter,
		DefinitelyPreSend: preSend,
		FailureCode:       fmt.Sprintf("upstream_%d", status),
	}
}

// ParseRetryAfter parses Retry-After header values in seconds or HTTP-date format.
func ParseRetryAfter(raw string) time.Duration {
	v := strings.TrimSpace(raw)
	if v == "" {
		return 0
	}
	if secs, err := strconv.Atoi(v); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	if t, err := http.ParseTime(v); err == nil {
		if d := time.Until(t); d > 0 {
			return d
		}
	}
	return 0
}

func isPublicIP(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	return httpclient.IsPublicAddr(addr.Unmap())
}

func resolveAndCheckIP(ctx context.Context, host string, allowPrivate bool) (net.IP, error) {
	if ip := net.ParseIP(host); ip != nil {
		if !allowPrivate && !isPublicIP(ip) {
			return nil, fmt.Errorf("%w: private ip %s is blocked", model.ErrForbidden, ip.String())
		}
		return ip, nil
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("resolve host %q: %w", host, err)
	}
	for _, candidate := range ips {
		if !allowPrivate && !isPublicIP(candidate.IP) {
			return nil, fmt.Errorf("%w: host %q resolved to non-public ip %s", model.ErrForbidden, host, candidate.IP.String())
		}
	}
	return ips[0].IP, nil
}

type boundedReadCloser struct {
	rc   io.ReadCloser
	left int64
}

func (b *boundedReadCloser) Read(p []byte) (int, error) {
	if b.left <= 0 {
		var extra [1]byte
		n, _ := b.rc.Read(extra[:])
		if n > 0 {
			return 0, io.ErrShortBuffer
		}
		return 0, io.EOF
	}
	if int64(len(p)) > b.left {
		p = p[:b.left]
	}
	n, err := b.rc.Read(p)
	b.left -= int64(n)
	return n, err
}

func (b *boundedReadCloser) Close() error {
	return b.rc.Close()
}

func applyHeaders(req *http.Request, headers map[string]string) {
	for k, v := range headers {
		key := strings.TrimSpace(k)
		if key == "" || strings.EqualFold(key, "authorization") || strings.EqualFold(key, "host") || strings.EqualFold(key, "content-length") {
			continue
		}
		req.Header.Set(key, strings.TrimSpace(v))
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
