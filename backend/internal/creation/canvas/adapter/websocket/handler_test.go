package websocket

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type stubYjsStore struct {
	state   application.YjsState
	headErr atomic.Pointer[error]
}

func (s *stubYjsStore) ReadYjsHead(_ context.Context, _ identity.Principal, _ uuid.UUID) (application.YjsHead, error) {
	if ep := s.headErr.Load(); ep != nil && *ep != nil {
		return application.YjsHead{}, *ep
	}
	return application.YjsHead{
		Epoch:     s.state.Epoch,
		CommitSeq: s.state.CommitSeq,
		Revision:  s.state.Document.Revision,
		Writable:  true,
	}, nil
}

func (s *stubYjsStore) ReadYjsDeltas(_ context.Context, _ identity.Principal, _, _ uuid.UUID, _, _ application.Revision, _ application.YjsHead) ([]application.YjsDelta, error) {
	return nil, nil
}

func (s *stubYjsStore) LoadYjs(_ context.Context, _ identity.Principal, _ uuid.UUID) (application.YjsState, error) {
	return s.state, nil
}

func (s *stubYjsStore) InitializeYjs(_ context.Context, _ identity.Principal, base application.YjsState, _ application.YjsCandidate) (application.YjsState, error) {
	return base, nil
}

func (s *stubYjsStore) CommitYjs(_ context.Context, _ identity.Principal, _ application.YjsState, _ application.YjsUpdate, _ *application.YjsCandidate, _ string) (application.YjsReceipt, error) {
	return application.YjsReceipt{}, nil
}

func (s *stubYjsStore) ResolveYjs(_ context.Context, _ identity.Principal, _ uuid.UUID, _ application.YjsUpdate) (*application.YjsReceipt, error) {
	return nil, nil
}

func TestYjsSocketCursorNoAuthStormAndSurvivesTransient503(t *testing.T) {
	gin.SetMode(gin.TestMode)
	docID := uuid.New()
	projectID := uuid.New()
	actorID := uuid.New()
	scopeID := uuid.New()
	epoch := uuid.New()

	store := &stubYjsStore{
		state: application.YjsState{
			YjsBinding: application.YjsBinding{
				DocumentID: docID,
				Epoch:      epoch,
				WriterTerm: 1,
				CommitSeq:  0,
			},
			State:     []byte{0, 0},
			GraphHash: strings.Repeat("a", 64),
			Document: application.DocumentDTO{
				ID:          docID,
				ProjectID:   projectID,
				Revision:    1,
				Permissions: application.Permissions{Read: true, Write: true},
			},
		},
	}

	var authCalls atomic.Int32
	var authErr atomic.Pointer[error]
	authFn := func(_ context.Context, _ *http.Request, _, _ uuid.UUID, _ string) (identity.Principal, bool, error) {
		authCalls.Add(1)
		if ep := authErr.Load(); ep != nil && *ep != nil {
			return identity.Principal{}, false, *ep
		}
		return identity.Principal{ID: actorID, ScopeID: scopeID}, true, nil
	}

	router := gin.New()
	var handler *Handler
	srv := httptest.NewUnstartedServer(router)
	origin := "http://" + srv.Listener.Addr().String()
	handler = NewHandler(authFn, origin).WithYjs(application.NewYjsService(store, nil))
	handler.Register(t.Context(), router.Group("/api"))
	srv.Start()
	t.Cleanup(srv.Close)

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/canvases/" + docID.String() + "/live?yjs_delta=1"
	headers := http.Header{"Origin": []string{origin}}
	conn, resp, err := websocket.Dial(t.Context(), wsURL, &websocket.DialOptions{HTTPHeader: headers})
	if resp != nil && resp.Body != nil {
		defer func() { _ = resp.Body.Close() }()
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })

	if err := wsjson.Write(t.Context(), conn, map[string]any{
		"type":             "join",
		"protocol_version": application.ProtocolVersion,
		"client_id":        uuid.New(),
		"scope_id":         scopeID,
		"csrf_token":       "csrf-token",
	}); err != nil {
		t.Fatal(err)
	}

	readType := func(want string) packet {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		defer cancel()
		for {
			var p packet
			if err := wsjson.Read(ctx, conn, &p); err != nil {
				t.Fatalf("reading %s: %v", want, err)
			}
			if p.Type == want {
				return p
			}
		}
	}

	readType("yjs_snapshot")
	readType("heartbeat")
	readType("yjs_presence")
	callsAfterJoin := authCalls.Load()

	// Send cursor updates and confirm they do not invoke authorize() or presence auth.
	if err := wsjson.Write(t.Context(), conn, map[string]any{
		"type": "yjs_presence",
		"body": map[string]any{"cursor": map[string]float64{"x": 10, "y": 20}},
	}); err != nil {
		t.Fatal(err)
	}
	readType("yjs_presence")
	if got := authCalls.Load(); got != callsAfterJoin {
		t.Fatalf("cursor/presence triggered %d extra authorize calls, want 0", got-callsAfterJoin)
	}

	// Send a burst of 5 messages without closing the socket via command_queue_full.
	for range 5 {
		if err := wsjson.Write(t.Context(), conn, map[string]any{
			"type":  "unknown_burst_probe",
			"op_id": uuid.NewString(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	for range 5 {
		p := readType("error")
		if p.Status != 422 {
			t.Fatalf("expected 422 invalid_message for burst probe, got %+v", p)
		}
	}

	// Rapid remote wakes within the 2s burst window reuse cached auth.
	callsBeforeBurst := authCalls.Load()
	handler.Notify(docID)
	readType("heartbeat")
	handler.Notify(docID)
	readType("heartbeat")
	if got := authCalls.Load(); got != callsBeforeBurst {
		t.Fatalf("wake burst triggered %d extra authorize calls within cache window, want 0", got-callsBeforeBurst)
	}

	// NotifyAll invalidates the burst auth cache immediately; transient 503 must NOT close the WebSocket.
	transient := errors.New("temporary backend hiccup")
	authErr.Store(&transient)
	handler.NotifyAll()
	errPkt := readType("error")
	if errPkt.Status != 503 || !errPkt.Retryable {
		t.Fatalf("expected retryable 503 packet, got %+v", errPkt)
	}

	// Clear transient error and verify the same socket recovers cleanly.
	var noErr error
	authErr.Store(&noErr)
	handler.NotifyAll()
	readType("heartbeat")

	// Definitive 401 revocation after NotifyAll MUST immediately close the socket
	// even within the 2s wake auth cache window.
	revoked := identity.ErrSessionInvalid
	authErr.Store(&revoked)
	handler.NotifyAll()
	revokedPkt := readType("error")
	if revokedPkt.Status != 401 {
		t.Fatalf("expected 401 packet on revocation, got %+v", revokedPkt)
	}
	closeCtx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	var afterClose packet
	if err := wsjson.Read(closeCtx, conn, &afterClose); err == nil {
		t.Fatalf("expected socket to close after 401, got %+v", afterClose)
	}
}

func TestOriginAllowedAndNotifyAll(t *testing.T) {
	if !originAllowed("http://localhost:1122", "http://localhost:1122") {
		t.Fatal("exact single origin should be allowed")
	}
	if !originAllowed("http://127.0.0.1:1122", "http://localhost:1122, http://127.0.0.1:1122") {
		t.Fatal("comma-separated allowlist origin should be allowed")
	}
	if originAllowed("https://evil.example", "http://localhost:1122,http://127.0.0.1:1122") {
		t.Fatal("unlisted origin must be rejected")
	}
	if originAllowed("", "http://localhost:1122") {
		t.Fatal("empty origin must be rejected")
	}

	h := NewHandler(nil, "http://localhost:1122")
	docA, docB := uuid.New(), uuid.New()
	chA, unsubA := h.subscribe(docA)
	defer unsubA()
	chB, unsubB := h.subscribe(docB)
	defer unsubB()

	h.NotifyAll()
	for name, ch := range map[string]<-chan struct{}{"docA": chA, "docB": chB} {
		select {
		case <-ch:
		case <-time.After(time.Second):
			t.Fatalf("NotifyAll did not wake watcher %s", name)
		}
	}
}
