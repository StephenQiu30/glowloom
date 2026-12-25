// Package adapter provides the unified, SSRF-fenced full-modality protocol execution
// layer for Glowloom's AI Gateway.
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
	"sync"
	"sync/atomic"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpclient"
)

// MaxResponseBytes caps upstream HTTP response bodies at 64 MiB (aligned with media drivers).
const MaxResponseBytes = 64 << 20

// FencedClient executes single-shot, zero-retry, SSRF-fenced HTTP requests
// with pooled TCP/TLS connections and dial-time IP pinning.
type FencedClient struct {
	AllowPrivateNetwork bool
	DefaultTimeout      time.Duration
	// OverrideTransport is used only by unit tests to inject httptest transports.
	OverrideTransport http.RoundTripper

	transportOnce sync.Once
	publicClient  *http.Client
	privateClient *http.Client
}

// NewFencedClient constructs a production SSRF-fenced client.
func NewFencedClient(allowPrivate bool) *FencedClient {
	return &FencedClient{
		AllowPrivateNetwork: allowPrivate,
		DefaultTimeout:      180 * time.Second,
	}
}

func newPooledFencedTransport(allowPrivate bool) *http.Transport {
	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	return &http.Transport{
		Proxy:                 nil,
		MaxIdleConns:          128,
		MaxIdleConnsPerHost:   32,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 60 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, fmt.Errorf("%w: invalid address %q", model.ErrInvalid, addr)
			}
			ips, resolveErr := resolveAndCheckIPs(ctx, host, allowPrivate)
			if resolveErr != nil {
				return nil, resolveErr
			}
			var lastErr error
			for _, ip := range ips {
				conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if dialErr == nil {
					return conn, nil
				}
				lastErr = dialErr
			}
			return nil, lastErr
		},
	}
}

func (c *FencedClient) pooledClient(allowPrivate bool) *http.Client {
	c.transportOnce.Do(func() {
		noRedirect := func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
		c.publicClient = &http.Client{
			Transport:     newPooledFencedTransport(false),
			CheckRedirect: noRedirect,
		}
		c.privateClient = &http.Client{
			Transport:     newPooledFencedTransport(true),
			CheckRedirect: noRedirect,
		}
	})
	if allowPrivate {
		return c.privateClient
	}
	return c.publicClient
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

// Do executes a single HTTP request with pooled connections, dial-time DNS pinning,
// SSRF blocking, no redirects, bounded default timeout, and pre-connect failure tracking.
func (c *FencedClient) Do(req *http.Request, allowPrivate bool) (*http.Response, error) {
	if req == nil || req.URL == nil {
		return nil, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_request", Cause: model.ErrInvalid}
	}
	effectivePrivate := allowPrivate || c.AllowPrivateNetwork
	if _, err := ValidateTargetURL(req.URL.String(), effectivePrivate); err != nil {
		return nil, &UpstreamError{DefinitelyPreSend: true, FailureCode: "invalid_endpoint", Cause: err}
	}

	reqCtx := req.Context()
	if _, hasDeadline := reqCtx.Deadline(); !hasDeadline {
		timeout := c.DefaultTimeout
		if timeout <= 0 {
			timeout = 180 * time.Second
		}
		var cancel context.CancelFunc
		reqCtx, cancel = context.WithTimeout(reqCtx, timeout)
		_ = cancel // bound to resp.Body close or failure below
		outReq := req.Clone(reqCtx)
		resp, err := c.doWithTrace(outReq, effectivePrivate)
		if err != nil {
			cancel()
			return nil, err
		}
		resp.Body = &cancelReadCloser{ReadCloser: resp.Body, cancel: cancel}
		return resp, nil
	}

	return c.doWithTrace(req, effectivePrivate)
}

func (c *FencedClient) doWithTrace(req *http.Request, effectivePrivate bool) (*http.Response, error) {
	var gotConn atomic.Bool
	trace := &httptrace.ClientTrace{
		GotConn: func(_ httptrace.GotConnInfo) {
			gotConn.Store(true)
		},
	}
	outReq := req.Clone(httptrace.WithClientTrace(req.Context(), trace))

	var client *http.Client
	if c.OverrideTransport != nil {
		client = &http.Client{
			Transport: c.OverrideTransport,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	} else {
		client = c.pooledClient(effectivePrivate)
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

func resolveAndCheckIPs(ctx context.Context, host string, allowPrivate bool) ([]net.IP, error) {
	if ip := net.ParseIP(host); ip != nil {
		if !allowPrivate && !isPublicIP(ip) {
			return nil, fmt.Errorf("%w: private ip %s is blocked", model.ErrForbidden, ip.String())
		}
		return []net.IP{ip}, nil
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("resolve host %q: %w", host, err)
	}
	out := make([]net.IP, 0, len(ips))
	for _, candidate := range ips {
		if !allowPrivate && !isPublicIP(candidate.IP) {
			return nil, fmt.Errorf("%w: host %q resolved to non-public ip %s", model.ErrForbidden, host, candidate.IP.String())
		}
		out = append(out, candidate.IP)
	}
	return out, nil
}

type cancelReadCloser struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelReadCloser) Close() error {
	defer c.cancel()
	return c.ReadCloser.Close()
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
