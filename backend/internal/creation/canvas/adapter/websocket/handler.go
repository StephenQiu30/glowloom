// Package websocket carries Yjs updates and durable receipts.
package websocket

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// Authorize revalidates credentials and document read/write authority. It must
// not touch session activity; heartbeat traffic is not human activity.
type Authorize func(context.Context, *http.Request, uuid.UUID, uuid.UUID, string) (identity.Principal, bool, error)

// ResolveAdmission obtains document access for a Canvas socket before it joins.
type ResolveAdmission func(context.Context, *http.Request, uuid.UUID, uuid.UUID, string) (application.AccessAdmission, error)

// Handler owns only bounded connection notification hints, never document data.
type Handler struct {
	transport       HocuspocusRuntime
	rooms           *RoomRouter
	presence        map[uuid.UUID]*presenceRoom
	projectPresence map[uuid.UUID]*projectPresence
	yjs             *application.YjsService
	authorize       Authorize
	admit           ResolveAdmission
	origin          string
	mu              sync.Mutex
	watchers        map[uuid.UUID]map[chan struct{}]struct{}
	authEpoch       atomic.Uint64
}

// WithRooms enables project routing before the WebSocket upgrade.
func (h *Handler) WithRooms(router *RoomRouter) *Handler { h.rooms = router; return h }

// NewHandler injects the existing application and current session authority.
func NewHandler(authorize Authorize, origin string) *Handler {
	return &Handler{authorize: authorize, origin: origin, watchers: make(map[uuid.UUID]map[chan struct{}]struct{})}
}

// WithAdmission installs the callback that rechecks socket authority.
func (h *Handler) WithAdmission(resolve ResolveAdmission) *Handler {
	h.admit = resolve
	return h
}

// Register binds socket lifetimes to the API role rather than hijacked requests.
func (h *Handler) Register(lifetime context.Context, group *gin.RouterGroup) {
	group.GET("/canvases/:id/live", func(c *gin.Context) { h.serve(lifetime, c) })
}

// Notify wakes current subscribers after an external commit. A missed hint is
// repaired by heartbeat reading PostgreSQL; no notification is a durable receipt.
func (h *Handler) Notify(id uuid.UUID) {
	h.notifyExcept(id, nil)
}

func (h *Handler) notifyExcept(id uuid.UUID, sender <-chan struct{}) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.watchers[id] {
		if ch == sender {
			continue
		}
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// NotifyAll wakes every active canvas subscriber on this replica so urgent
// authority invalidations take effect immediately instead of waiting for the
// next periodic heartbeat tick.
func (h *Handler) NotifyAll() {
	h.authEpoch.Add(1)
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, set := range h.watchers {
		for ch := range set {
			select {
			case ch <- struct{}{}:
			default:
			}
		}
	}
}
func (h *Handler) subscribe(id uuid.UUID) (<-chan struct{}, func()) {
	ch := make(chan struct{}, 1)
	h.mu.Lock()
	if h.watchers[id] == nil {
		h.watchers[id] = make(map[chan struct{}]struct{})
	}
	h.watchers[id][ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.watchers[id], ch)
		if len(h.watchers[id]) == 0 {
			delete(h.watchers, id)
		}
	}
}

var errReadOnly = errors.New("canvas is currently read-only")

type recoveryReport struct {
	Reason         string `json:"reason"`
	ElapsedMS      int64  `json:"elapsed_ms"`
	LastFrameAgeMS int64  `json:"last_frame_age_ms"`
	Pending        int    `json:"pending"`
}
type incoming struct {
	Resume          *sceneCursor    `json:"resume,omitempty"`
	Recovery        *recoveryReport `json:"recovery,omitempty"`
	Type            string          `json:"type"`
	ProtocolVersion int             `json:"protocol_version"`
	ClientID        uuid.UUID       `json:"client_id"`
	ScopeID         uuid.UUID       `json:"scope_id"`
	CSRFToken       string          `json:"csrf_token"`
	OpID            string          `json:"op_id"`
	Body            json.RawMessage `json:"body"`
}
type yjsDeltaBatch struct {
	Epoch   uuid.UUID              `json:"epoch"`
	FromSeq application.Revision   `json:"fromSeq"`
	Updates []application.YjsDelta `json:"updates"`
}

type packet struct {
	Opening           *sceneOpening                 `json:"opening,omitempty"`
	MovePreview       bool                          `json:"move_preview,omitempty"`
	YjsDelta          *yjsDeltaBatch                `json:"yjs_delta,omitempty"`
	EditorCapacity    *editorCapacity               `json:"editor_capacity,omitempty"`
	Presence          []Presence                    `json:"presence,omitempty"`
	YjsVersions       []application.YjsVersion      `json:"yjs_versions,omitempty"`
	YjsRestore        *application.YjsRestoreResult `json:"yjs_restore,omitempty"`
	YjsState          *application.YjsState         `json:"yjs_state,omitempty"`
	YjsReceipt        *application.YjsReceipt       `json:"yjs_receipt,omitempty"`
	Type              string                        `json:"type"`
	Retryable         bool                          `json:"retryable"`
	ActorID           uuid.UUID                     `json:"actor_id,omitempty"`
	Revision          int64                         `json:"revision,omitempty,string"`
	Permissions       *application.Permissions      `json:"permissions,omitempty"`
	SupportedVersions []int                         `json:"supported_versions,omitempty"`
	OpID              string                        `json:"op_id,omitempty"`
	Status            int                           `json:"status,omitempty"`
	Code              string                        `json:"code,omitempty"`
	Document          *application.DocumentDTO      `json:"document,omitempty"`
}

func originAllowed(origin, configured string) bool {
	if origin == "" || configured == "" {
		return false
	}
	for _, candidate := range strings.Split(configured, ",") {
		if strings.TrimSpace(candidate) == origin {
			return true
		}
	}
	return false
}

func (h *Handler) serve(lifetime context.Context, c *gin.Context) {
	if !originAllowed(c.GetHeader("Origin"), h.origin) {
		httpapi.WriteProblem(c, 403, "origin_forbidden", nil)
		return
	}
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	if h.rooms != nil {
		h.rooms.route(c, id, h.accept)
		return
	}
	h.accept(lifetime, c, id)
}

func (h *Handler) accept(lifetime context.Context, c *gin.Context, id uuid.UUID) {
	options := websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled}
	streaming := c.Request.URL.Query().Get("yjs_stream") == "1"
	useHocuspocus := c.Query("hocuspocus") == "1"
	binarySnapshot := !useHocuspocus && streaming && c.Request.URL.Query().Get("binary_snapshot") == "1"
	compressedSnapshot := binarySnapshot && c.Request.URL.Query().Get("snapshot_codec") == "zstd"
	if streaming {
		// An initial snapshot can be several MB. Small control messages and
		// cursor samples do not need compression or a shared dictionary.
		options.CompressionMode = websocket.CompressionNoContextTakeover
		options.CompressionThreshold = 4096
	}
	conn, err := websocket.Accept(c.Writer, c.Request, &options)
	if err != nil {
		return
	}
	started := time.Now()
	log := slog.With("connection_id", uuid.NewString(), "canvas_id", id.String(), "request_id", c.GetString("request_id"))
	log.Info("canvas.socket.open")
	var closed sync.Once
	finish := func(reason string, code int) {
		closed.Do(func() {
			log.Info("canvas.socket.close", "reason", reason, "code", code, "duration_ms", time.Since(started).Milliseconds())
		})
	}
	defer func() { _ = conn.CloseNow() }()
	ctx, cancel := context.WithCancel(lifetime)
	defer cancel()
	conn.SetReadLimit(2 << 20) // bounded base64 Yjs update plus its immutable envelope
	// Keep the control reader moving while a database command runs. Sync hints
	// coalesce; bounded command buffering avoids dropping active sockets during
	// short bursts while still protecting against unbounded memory growth.
	messages := make(chan incoming, 32)
	cursors := make(chan incoming, 1)
	syncRequests := make(chan struct{}, 1)
	readerDone := make(chan struct{})
	read, write := conn.Read, conn.Write
	drain := func() {}
	if useHocuspocus {
		if h.transport == nil {
			return
		}
		stream, err := h.transport.Hocuspocus(ctx, id.String())
		if err != nil {
			return
		}
		read, write, drain = bridge(ctx, cancel, conn, stream)
	}
	var sendMu sync.Mutex
	send := func(p packet) bool {
		kind, body, err := p.encode(binarySnapshot)
		if err != nil {
			return false
		}
		sendMu.Lock()
		defer sendMu.Unlock()
		// Leave space for the routing key and gRPC envelope.
		if len(body) > 16<<20 || (useHocuspocus && len(body) > (16<<20)-1024) {
			body = []byte(`{"type":"error","status":413,"code":"canvas_capacity_exceeded","retryable":false}`)
			writeCtx, stop := context.WithTimeout(ctx, 5*time.Second)
			defer stop()
			_ = write(writeCtx, websocket.MessageText, body)
			return false
		}
		if compressedSnapshot && kind == websocket.MessageBinary {
			body = compressSceneSnapshot(body)
		}
		writeTimeout := 5 * time.Second
		if streaming && p.largeSnapshot() {
			writeTimeout = sceneDownloadTimeout
		}
		writeCtx, stop := context.WithTimeout(ctx, writeTimeout)
		defer stop()
		if err := write(writeCtx, kind, body); err != nil {
			finish("write_failed", int(websocket.CloseStatus(err)))
			return false
		}
		return true
	}
	go func() {
		defer close(readerDone)
		defer cancel()
		for {
			kind, body, err := read(ctx)
			if err != nil {
				if ctx.Err() == nil {
					finish("peer_read_ended", int(websocket.CloseStatus(err)))
				}
				return
			}
			var msg incoming
			decoder := json.NewDecoder(bytes.NewReader(body))
			decoder.DisallowUnknownFields()
			if kind != websocket.MessageText || !json.Valid(body) || decoder.Decode(&msg) != nil {
				msg.Type = "invalid_message"
			}
			if msg.Type == "yjs_presence" {
				// Only the reader writes this mailbox. Replace any unconsumed cursor.
				select {
				case <-cursors:
				default:
				}
				cursors <- msg
				continue
			}
			if msg.Type == "sync" {
				select {
				case syncRequests <- struct{}{}:
				default:
				}
				continue
			}
			select {
			case messages <- msg:
			case <-ctx.Done():
				return
			default:
				if !send(packet{Type: "error", OpID: msg.OpID, Status: 429, Code: "command_queue_full", Retryable: true}) {
					finish("command_queue_full", 0)
					return
				}
			}
		}
	}()
	defer func() {
		if lifetime.Err() != nil {
			finish("service_stopped", 0)
		} else {
			finish("session_ended", 0)
		}
		cancel()
		_ = conn.CloseNow()
		<-readerDone
	}()
	defer drain()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	var join incoming
	select {
	case <-ctx.Done():
		return
	case <-timer.C:
		finish("join_timeout", 0)
		return
	case join = <-messages:
	}
	if join.Type == "invalid_message" {
		send(packet{Type: "error", Status: 422, Code: "invalid_message"})
		return
	}
	if join.ProtocolVersion != application.ProtocolVersion {
		send(packet{Type: "error", Status: 422, Code: "unsupported_protocol_version", SupportedVersions: []int{application.ProtocolVersion}})
		return
	}
	if h.yjs == nil {
		send(packet{Type: "error", Status: 503, Code: "collaboration_unavailable", Retryable: true})
		return
	}
	h.serveYjs(ctx, c.Request, conn, id, join, messages, cursors, syncRequests, send, finish, log)
}

func problem(err error) (int, string) {
	var rejection *domain.OperationError
	var runtimeRejection *application.YjsRejection
	switch {
	case errors.As(err, &runtimeRejection):
		if runtimeRejection.Code == "STATE_TOO_LARGE" {
			return 413, "canvas_capacity_exceeded"
		}
		return 422, runtimeRejection.Code
	case errors.As(err, &rejection):
		if rejection.Code == "canvas_capacity_exceeded" {
			return 413, rejection.Code
		}
		return 409, rejection.Code
	case errors.Is(err, errReadOnly):
		return 409, "canvas_read_only"
	case errors.Is(err, identity.ErrSessionInvalid):
		return 401, "session_invalid"
	case errors.Is(err, identity.ErrAccessExpired):
		return 401, "access_expired"
	case errors.Is(err, identity.ErrForbidden):
		return 403, "forbidden"
	case errors.Is(err, application.ErrNotFound), errors.Is(err, media.ErrNotFound):
		return 404, "not_found"
	case errors.Is(err, domain.ErrStoryboardConflict):
		return 409, "protected_storyboard"
	case errors.Is(err, application.ErrYjsContention):
		return 409, "review_stale"
	case errors.Is(err, application.ErrIdempotencyConflict):
		return 409, "op_id_reused"
	case errors.Is(err, domain.ErrGraphReadOnly):
		return 422, "canvas_graph_read_only"
	case errors.Is(err, domain.ErrUnsupportedCommand):
		return 422, "unsupported_command"
	case errors.Is(err, domain.ErrInvalidCommand):
		return 422, "invalid_request"
	default:
		return 503, "dependency_unavailable"
	}
}
