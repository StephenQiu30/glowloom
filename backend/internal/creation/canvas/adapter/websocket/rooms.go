package websocket

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

const roomHop = "X-Glowloom-Room-Hop"

var replicaName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

// RoomStore resolves projects without reading content. Admission still occurs
// on the owning gateway, including for internally forwarded WebSockets.
type RoomStore interface {
	DocumentProject(context.Context, uuid.UUID) (uuid.UUID, error)
	ClaimRoom(context.Context, uuid.UUID, application.RoomOwner, time.Duration) (application.RoomOwner, error)
	RenewRoom(context.Context, uuid.UUID, uuid.UUID, time.Duration) error
	ReleaseRoom(context.Context, uuid.UUID, uuid.UUID) error
}

// RoomRouter keeps all of a project's canvases on one gateway. Each document
// has independent presence, but editor seats span the project.
type RoomRouter struct {
	lifetime context.Context
	store    RoomStore
	id       string
	peers    map[string]*httputil.ReverseProxy
	ttl      time.Duration
	mu       sync.Mutex
	active   map[uuid.UUID]*liveProject
}

type liveProject struct {
	project uuid.UUID
	ready   chan struct{}
	refs    int         // protected by RoomRouter.mu
	idle    *time.Timer // protected by RoomRouter.mu
	// Immutable after ready closes.
	owner  application.RoomOwner
	ctx    context.Context
	cancel context.CancelFunc
	err    error
}

// NewRoomRouter accepts only explicitly configured private origins. The lease
// table contains opaque replica names, never a network destination or secret.
func NewRoomRouter(lifetime context.Context, store RoomStore, id, peers string) (*RoomRouter, error) {
	if id == "" && peers == "" {
		return nil, nil
	}
	invalid := errors.New("invalid Canvas room replica ID or peer origins")
	if store == nil || !replicaName.MatchString(id) {
		return nil, invalid
	}
	routes := make(map[string]*httputil.ReverseProxy)
	origins := make(map[string]bool)
	for entry := range strings.SplitSeq(peers, ",") {
		key, raw, ok := strings.Cut(strings.TrimSpace(entry), "=")
		target, err := url.Parse(raw)
		if !ok || err != nil || !replicaName.MatchString(key) || routes[key] != nil ||
			(target.Scheme != "http" && target.Scheme != "https") || target.Hostname() == "" ||
			target.User != nil || target.Opaque != "" || target.RawQuery != "" || target.ForceQuery ||
			target.Fragment != "" || target.RawPath != "" || (target.Path != "" && target.Path != "/") {
			return nil, invalid
		}
		if port := target.Port(); port != "" {
			value, err := strconv.ParseUint(port, 10, 16)
			if err != nil || value == 0 {
				return nil, invalid
			}
		} else if strings.HasSuffix(target.Host, ":") {
			return nil, invalid
		}
		target.Path = ""
		origin := strings.ToLower(target.String())
		if origins[origin] {
			return nil, invalid
		}
		origins[origin] = true
		routes[key] = roomProxy(target)
	}
	if len(routes) < 2 || routes[id] == nil {
		return nil, invalid
	}
	return &RoomRouter{lifetime: lifetime, store: store, id: id, peers: routes, ttl: 6 * time.Second, active: make(map[uuid.UUID]*liveProject)}, nil
}

func roomProxy(target *url.URL) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Transport: &http.Transport{DialContext: (&net.Dialer{Timeout: 2 * time.Second, KeepAlive: 30 * time.Second}).DialContext, ResponseHeaderTimeout: 5 * time.Second, TLSHandshakeTimeout: 3 * time.Second, IdleConnTimeout: 30 * time.Second},
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Host = pr.In.Host
			pr.Out.Header.Set(roomHop, "1")
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusServiceUnavailable)
		},
	}
}

func (r *RoomRouter) acquire(project uuid.UUID) *liveProject {
	r.mu.Lock()
	defer r.mu.Unlock()
	p := r.active[project]
	if p == nil {
		p = &liveProject{project: project, ready: make(chan struct{})}
		r.active[project] = p
		go r.own(p)
	}
	if p.idle != nil {
		p.idle.Stop()
		p.idle = nil
	}
	p.refs++
	return p
}

// A disconnected waiter may leave before the election completes.
func (r *RoomRouter) release(p *liveProject) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p.refs--
	if p.refs == 0 {
		select {
		case <-p.ready:
			r.retireIfIdle(p)
		default:
		}
	}
}

// A browser reload often overlaps the previous socket's teardown. Retain only
// the lease briefly, never a seat, identity, document or a closed connection.
// Called with r.mu held.
func (r *RoomRouter) retireIfIdle(p *liveProject) {
	if p.ctx == nil || p.ctx.Err() != nil || p.refs != 0 {
		return
	}
	p.idle = time.AfterFunc(r.ttl/12, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if p.refs == 0 && r.active[p.project] == p {
			p.cancel()
		}
	})
}

func (r *RoomRouter) forget(p *liveProject) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.active[p.project] == p {
		delete(r.active, p.project)
	}
}

func (r *RoomRouter) own(p *liveProject) {
	candidate := application.RoomOwner{Replica: r.id, Token: uuid.New()}
	started := time.Now()
	ctx, stop := context.WithTimeout(r.lifetime, r.ttl/3)
	p.owner, p.err = r.store.ClaimRoom(ctx, p.project, candidate, r.ttl)
	stop()
	if p.err != nil || p.owner != candidate {
		// No cache of foreign owners. The next handshake must observe a takeover.
		if p.owner.Replica == r.id {
			p.err = application.ErrRoomLost
		}
		r.forget(p)
		close(p.ready)
		return
	}
	p.ctx, p.cancel = context.WithCancel(application.WithRoomFence(r.lifetime, p.project, candidate.Token))
	r.mu.Lock()
	r.retireIfIdle(p)
	close(p.ready)
	r.mu.Unlock()
	r.maintain(p, started)
	p.cancel()
	// A late release can only remove this token. A failed release is bounded
	// by the lease TTL, including when an entire replica disappears.
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(r.lifetime), r.ttl/3)
	defer cancel()
	_ = r.store.ReleaseRoom(cleanup, p.project, candidate.Token)
	r.forget(p)
}

func (r *RoomRouter) maintain(p *liveProject, started time.Time) {
	// Compute a conservative local cutoff from *before* the DB round trip.
	// Even if a refresh is stuck, the independent timer closes every socket.
	deadline := func(t time.Time) time.Duration { return time.Until(t.Add(5 * r.ttl / 6)) }
	cutoff := time.AfterFunc(deadline(started), p.cancel)
	defer cutoff.Stop()
	tick := time.NewTicker(r.ttl / 3)
	defer tick.Stop()
	for {
		select {
		case <-p.ctx.Done():
			return
		case <-tick.C:
			start := time.Now()
			ctx, stop := context.WithTimeout(p.ctx, r.ttl/3)
			err := r.store.RenewRoom(ctx, p.project, p.owner.Token, r.ttl)
			stop()
			if err != nil || !cutoff.Stop() {
				return
			}
			cutoff.Reset(deadline(start))
		}
	}
}

func (r *RoomRouter) route(c *gin.Context, document uuid.UUID, accept func(context.Context, *gin.Context, uuid.UUID)) {
	unavailable := func() { httpapi.WriteProblem(c, http.StatusServiceUnavailable, "canvas_room_unavailable", nil) }
	if !strings.EqualFold(c.GetHeader("Upgrade"), "websocket") {
		httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_upgrade", nil)
		return
	}
	lookup, cancel := context.WithTimeout(c.Request.Context(), r.ttl/3)
	project, err := r.store.DocumentProject(lookup, document)
	cancel()
	if err != nil || project == uuid.Nil {
		unavailable()
		return
	}
	p := r.acquire(project)
	select {
	case <-c.Request.Context().Done():
		r.release(p)
		return
	case <-r.lifetime.Done():
		r.release(p)
		unavailable()
		return
	case <-p.ready:
	}
	if p.err != nil {
		r.release(p)
		unavailable()
		return
	}
	if p.ctx != nil {
		defer r.release(p)
		if p.ctx.Err() != nil {
			unavailable()
			return
		}
		accept(p.ctx, c, document)
		return
	}
	r.release(p)
	proxy := r.peers[p.owner.Replica]
	if proxy == nil || c.GetHeader(roomHop) != "" {
		unavailable()
		return
	}
	ctx, stop := context.WithCancel(c.Request.Context())
	defer stop()
	detach := context.AfterFunc(r.lifetime, stop)
	defer detach()
	proxy.ServeHTTP(c.Writer, c.Request.WithContext(ctx))
}
