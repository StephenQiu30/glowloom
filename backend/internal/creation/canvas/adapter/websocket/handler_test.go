package websocket

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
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
	state      application.YjsState
	headErr    atomic.Pointer[error]
	resolves   atomic.Int32
	replay     atomic.Pointer[application.YjsReceipt]
	beforeHead func()
}

func (s *stubYjsStore) ReadYjsHead(_ context.Context, _ identity.Principal, _ uuid.UUID) (application.YjsHead, error) {
	if s.beforeHead != nil {
		s.beforeHead()
	}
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

func (s *stubYjsStore) ReadYjsDeltas(_ context.Context, _ identity.Principal, _ uuid.UUID, _ application.YjsDeltaRange) ([]application.YjsDelta, error) {
	return nil, nil
}

func (s *stubYjsStore) LoadYjs(_ context.Context, _ identity.Principal, _ uuid.UUID) (application.YjsState, error) {
	return s.state, nil
}

func (s *stubYjsStore) InitializeYjs(_ context.Context, _ identity.Principal, base application.YjsState, _ application.YjsCandidate) (application.YjsState, error) {
	return base, nil
}

func (s *stubYjsStore) CommitYjs(_ context.Context, _ identity.Principal, _ application.YjsState, update application.YjsUpdate, _ *application.YjsCandidate, rejection string) (application.YjsReceipt, error) {
	return application.YjsReceipt{UpdateID: update.UpdateID, Status: application.YjsReceiptStatusRejected, Code: rejection}, nil
}

func (s *stubYjsStore) ResolveYjs(_ context.Context, _ identity.Principal, _ uuid.UUID, _ application.YjsUpdate) (*application.YjsReceipt, error) {
	s.resolves.Add(1)
	return s.replay.Load(), nil
}

func TestYjsSubmitResolvesOnceAndNotifiesPeersBeforeSenderCatchup(t *testing.T) {
	doc, actor, scope, client, epoch := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	router := gin.New()
	server := httptest.NewUnstartedServer(router)
	origin := "http://" + server.Listener.Addr().String()
	var readOnly atomic.Bool
	h := NewHandler(func(context.Context, *http.Request, uuid.UUID, uuid.UUID, string) (identity.Principal, bool, error) {
		return identity.Principal{ID: actor, ScopeID: scope}, !readOnly.Load(), nil
	}, origin)
	peer, unsubscribe := h.subscribe(doc)
	defer unsubscribe()
	var notified atomic.Bool
	var heads atomic.Int32
	store := &stubYjsStore{
		state: application.YjsState{
			YjsBinding: application.YjsBinding{DocumentID: doc, Epoch: epoch, WriterTerm: 1},
			Document:   application.DocumentDTO{ID: doc, ProjectID: uuid.New(), Revision: 1, Permissions: application.Permissions{Read: true, Write: true}},
			State:      []byte{0, 0},
		},
		beforeHead: func() {
			if heads.Add(1) != 2 {
				return
			}
			select {
			case <-peer:
				notified.Store(true)
			default:
			}
		},
	}
	h.WithYjs(application.NewYjsService(store, nil)).Register(t.Context(), router.Group("/api"))
	server.Start()
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	conn, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http")+"/api/canvases/"+doc.String()+"/live?yjs_delta=1", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{origin}}})
	if resp != nil && resp.Body != nil {
		defer func() { _ = resp.Body.Close() }()
	}
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseNow() }()
	exchange := func(msg any, want string) packet {
		t.Helper()
		if err := wsjson.Write(ctx, conn, msg); err != nil {
			t.Fatal(err)
		}
		for {
			var p packet
			if err := wsjson.Read(ctx, conn, &p); err != nil {
				t.Fatal(err)
			}
			if p.Type == want {
				return p
			}
			if p.Type == "error" {
				t.Fatalf("unexpected error: %+v", p)
			}
		}
	}
	exchange(map[string]any{"type": "join", "protocol_version": application.ProtocolVersion, "client_id": client, "scope_id": scope, "csrf_token": "csrf-token"}, "yjs_snapshot")
	body := application.YjsUpdate{Epoch: epoch, SessionID: client, UpdateID: uuid.New(), Update: []byte{1}}
	body.PayloadHash = fmt.Sprintf("%x", sha256.Sum256(body.Update))
	submit := func() map[string]any {
		return map[string]any{"type": "yjs_submit", "op_id": body.UpdateID.String(), "body": body}
	}
	// Unguarded writes must still go through the service and be rejected.
	r := exchange(submit(), "yjs_ack").YjsReceipt
	if r == nil || r.Code != "WRITE_BASE_REQUIRED" || store.resolves.Load() != 1 || notified.Load() {
		t.Errorf("unguarded submission: receipt=%+v resolves=%d notified=%t", r, store.resolves.Load(), notified.Load())
	}
	// A known receipt is readable after downgrade, but a new write is not.
	readOnly.Store(true)
	body.UpdateID = uuid.New()
	store.replay.Store(&application.YjsReceipt{Epoch: epoch, UpdateID: body.UpdateID, Status: application.YjsReceiptStatusAccepted})
	r = exchange(submit(), "yjs_ack").YjsReceipt
	if r == nil || r.UpdateID != body.UpdateID || !notified.Load() {
		t.Errorf("peer should be notified before sender catch-up: receipt=%+v notified=%t", r, notified.Load())
	}
	store.replay.Store(nil)
	body.UpdateID = uuid.New()
	if got := exchange(submit(), "error"); got.Status != 409 || got.Code != "canvas_read_only" {
		t.Fatalf("expected read-only denial: %+v", got)
	}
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
	var holdNext atomic.Bool
	entered, resume := make(chan struct{}), make(chan struct{})
	defer close(resume)
	authFn := func(_ context.Context, _ *http.Request, _, _ uuid.UUID, _ string) (identity.Principal, bool, error) {
		authCalls.Add(1)
		if holdNext.Swap(false) {
			close(entered)
			<-resume
		}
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
	if !readType("yjs_presence").MovePreview {
		t.Fatal("missing drag preview capability")
	}
	callsAfterJoin := authCalls.Load()

	// Send cursor updates and confirm they do not invoke authorize() or presence auth.
	if err := wsjson.Write(t.Context(), conn, map[string]any{
		"type": "yjs_presence",
		"body": presenceInput{
			Cursor:   &Cursor{X: 10, Y: 20},
			Activity: &presenceActivity{Kind: "move", NodeIDs: []string{"n"}, Positions: []Cursor{{X: 200, Y: 100}}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	moving := readType("yjs_presence")
	if len(moving.Presence) != 1 || moving.Presence[0].Activity == nil || len(moving.Presence[0].Activity.Positions) != 1 || moving.Presence[0].Activity.Positions[0] != (Cursor{X: 200, Y: 100}) {
		t.Fatalf("missing move preview: %+v", moving.Presence)
	}
	// A release in the cursor rate-limit window must eventually clear the preview.
	if err := wsjson.Write(t.Context(), conn, map[string]any{"type": "yjs_presence", "body": presenceInput{}}); err != nil {
		t.Fatal(err)
	}
	cleared := readType("yjs_presence")
	if len(cleared.Presence) != 1 || cleared.Presence[0].Activity != nil || cleared.Presence[0].Cursor != nil {
		t.Fatalf("stale move preview: %+v", cleared.Presence)
	}
	if got := authCalls.Load(); got != callsAfterJoin {
		t.Fatalf("cursor/presence triggered %d extra authorize calls, want 0", got-callsAfterJoin)
	}

	// An operation waiting for an external service must not hold up the last
	// coordinates of the next release. Only already-admitted presence may pass.
	holdNext.Store(true)
	if err := wsjson.Write(t.Context(), conn, map[string]any{"type": "sync"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("command did not start")
	}
	observer := uuid.New()
	wake, _, leave, ok := handler.joinPresence(docID, projectID, actorID, observer)
	if !ok {
		t.Fatal("observer could not join")
	}
	defer leave()
	<-wake
	end := Cursor{X: 792.3125, Y: 468.421875}
	if err := wsjson.Write(t.Context(), conn, map[string]any{
		"type": "yjs_presence",
		"body": presenceInput{Activity: &presenceActivity{Kind: "move", NodeIDs: []string{"n"}, Positions: []Cursor{end}}},
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-wake:
		peers, _ := handler.presenceSnapshot(docID, observer)
		seen := false
		for _, peer := range peers {
			if peer.Activity != nil && len(peer.Activity.Positions) == 1 && peer.Activity.Positions[0] == end {
				seen = true
			}
		}
		if !seen {
			t.Fatal("missing final position during blocked command")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("preview waited behind a durable command")
	}
	resume <- struct{}{}
	readType("heartbeat")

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

func TestSnapshotFrameIsAtomicAndOptIn(t *testing.T) {
	data := bytes.Repeat([]byte{0, '\n', '\r', 255}, sceneSnapshotThreshold/4)
	state := application.YjsState{State: data, Document: application.DocumentDTO{Name: "场景\n🌏"}}
	p := packet{Type: "yjs_snapshot", YjsState: &state, ActorID: uuid.New()}
	kind, raw, err := p.encode(true)
	if err != nil || kind != websocket.MessageBinary {
		t.Fatalf("expected a binary snapshot, got %v, %v", kind, err)
	}
	metadata, payload, ok := bytes.Cut(raw, []byte{'\n'})
	var header packet
	if !ok || json.Unmarshal(metadata, &header) != nil || header.ActorID != p.ActorID || header.YjsState == nil ||
		header.YjsState.Document.Name != state.Document.Name || header.YjsState.State != nil || !bytes.Equal(payload, data) {
		t.Fatal("binary snapshot lost actor, metadata or original bytes")
	}
	for _, negotiated := range []bool{false, true} {
		if negotiated {
			state.State = data[:sceneSnapshotThreshold-1]
		}
		kind, text, err := p.encode(negotiated)
		var decoded packet
		if err != nil || kind != websocket.MessageText || json.Unmarshal(text, &decoded) != nil ||
			decoded.YjsState == nil || !bytes.Equal(decoded.YjsState.State, state.State) || len(state.State) == 0 {
			t.Fatal("legacy clients and small frames require the original text representation")
		}
	}
}
