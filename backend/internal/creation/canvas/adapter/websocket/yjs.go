package websocket

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const sceneDownloadTimeout = 150 * time.Second

// WithYjs enables collaboration only when the private runtime is configured.
func (h *Handler) WithYjs(service *application.YjsService) *Handler { h.yjs = service; return h }
func (h *Handler) serveYjs(ctx context.Context, request *http.Request, conn *websocket.Conn, id uuid.UUID, join incoming, messages, cursors <-chan incoming, syncRequests <-chan struct{}, send func(packet) bool, finish func(string, int), log *slog.Logger) {
	if join.Type != "join" || join.ClientID == uuid.Nil || join.ScopeID == uuid.Nil || join.CSRFToken == "" {
		send(packet{Type: "error", Status: 422, Code: "invalid_join"})
		return
	}
	var pingAfter time.Time
	streaming := request.URL.Query().Get("yjs_stream") == "1"
	incremental := request.URL.Query().Get("yjs_delta") == "1"
	positions := request.URL.Query().Get("yjs_positions") == "1"
	suppressEcho := request.URL.Query().Get("presence_echo") == "0"
	var actorID uuid.UUID
	var lastActor identity.Principal
	var lastAuthAt time.Time
	var lastAuthExpiry time.Time
	var lastAuthEpoch uint64
	var lastEpoch uuid.UUID
	var lastSeq application.Revision = -1
	var lastRevision application.Revision
	var graphWritable bool
	var accessWritable, seatWritable bool
	var presenceWake chan struct{}
	var presenceSuperseded <-chan struct{}
	var leavePresence func()
	defer func() {
		if leavePresence != nil {
			leavePresence()
		}
	}()
	admitWrite := func(eligible bool) bool {
		seatWritable = h.setPresenceWritable(id, join.ClientID, presenceWake, eligible && accessWritable)
		return seatWritable
	}
	operationCtx := ctx
	authorize := func() (identity.Principal, error) {
		var actor identity.Principal
		var write bool
		var expiresAt time.Time
		var err error
		if h.admit != nil {
			recheck := func(callCtx context.Context) (application.AccessAdmission, error) {
				return h.admit(callCtx, request, id, join.ScopeID, join.CSRFToken)
			}
			admission, admissionErr := recheck(ctx)
			actor, write, expiresAt, err = admission.Actor, admission.Writable, admission.ExpiresAt, admissionErr
			operationCtx = application.WithCommitAdmission(application.WithAccessAdmission(ctx, admission), recheck)
		} else {
			actor, write, err = h.authorize(ctx, request, id, join.ScopeID, join.CSRFToken)
		}
		if err != nil {
			return actor, err
		}
		if actorID != uuid.Nil && actorID != actor.ID {
			return actor, identity.ErrForbidden
		}
		actorID = actor.ID
		lastActor = actor
		lastAuthAt = time.Now()
		lastAuthExpiry = expiresAt
		lastAuthEpoch = h.authEpoch.Load()
		accessWritable = write
		if !write && presenceWake != nil && seatWritable {
			admitWrite(false)
		}
		return actor, nil
	}
	const wakeAuthCacheTTL = 2 * time.Second
	const wakeAuthExpiryMargin = 500 * time.Millisecond
	canReuseWakeAuth := func() bool {
		if actorID == uuid.Nil || h.authEpoch.Load() != lastAuthEpoch {
			return false
		}
		now := time.Now()
		if now.Sub(lastAuthAt) >= wakeAuthCacheTTL {
			return false
		}
		if !lastAuthExpiry.IsZero() && !lastAuthExpiry.After(now.Add(wakeAuthExpiryMargin)) {
			return false
		}
		return true
	}
	fail := func(op string, err error) bool {
		status, code := problem(err)
		return send(packet{Type: "error", OpID: op, Status: status, Code: code, Retryable: status == 503}) && status != 401 && status != 403 && status != 404
	}
	syncHead := func(force, reauth bool) bool {
		actor := lastActor
		if reauth || actorID == uuid.Nil {
			var err error
			actor, err = authorize()
			if err != nil {
				status, reason := problem(err)
				if lastSeq >= 0 && status == 503 {
					return fail("", err)
				}
				finish(reason, 0)
				fail("", err)
				return false
			}
		}
		if !force && lastSeq >= 0 {
			var cursor application.YjsDeltaRange
			if incremental {
				cursor = application.YjsDeltaRange{Epoch: lastEpoch, FromSeq: lastSeq, FromRevision: lastRevision, Positions: positions}
			}
			head, deltas, err := h.yjs.Changes(operationCtx, actor, id, cursor)
			if err != nil {
				status, reason := problem(err)
				if status == 503 {
					return fail("", err)
				}
				finish(reason, 0)
				fail("", err)
				return false
			}
			if head.Epoch == lastEpoch && head.CommitSeq == lastSeq && head.Revision == lastRevision {
				canWrite := admitWrite(head.Writable && graphWritable)
				if positions && reauth && canWrite {
					h.yjs.RetainPositions(operationCtx, id, head)
				}
				return send(packet{Type: "heartbeat", Permissions: &application.Permissions{Read: true, Write: canWrite}, Revision: int64(head.Revision), ActorID: actor.ID})
			}
			if len(deltas) > 0 {
				last := deltas[len(deltas)-1]
				graphWritable = last.Document.ReadOnlyReason == nil
				canWrite := admitWrite(last.Document.Permissions.Write && head.Writable && graphWritable)
				for i := range deltas {
					permissions := &deltas[i].Document.Permissions
					permissions.Write = permissions.Write && canWrite
				}
				if !send(packet{Type: "yjs_delta", YjsDelta: &yjsDeltaBatch{Epoch: head.Epoch, FromSeq: lastSeq, Updates: deltas}, ActorID: actor.ID}) {
					return false
				}
				lastSeq, lastRevision = last.CommitSeq, last.Document.Revision
				return true
			}
		}
		state, err := h.yjs.Load(operationCtx, actor, id)
		if err != nil {
			status, reason := problem(err)
			if lastSeq >= 0 && status == 503 {
				return fail("", err)
			}
			finish(reason, 0)
			fail("", err)
			return false
		}
		if presenceWake == nil {
			var ok bool
			presenceWake, presenceSuperseded, leavePresence, ok = h.joinPresence(id, state.Document.ProjectID, actorID, join.ClientID)
			if !ok {
				send(packet{Type: "error", Status: 429, Code: "presence_capacity"})
				return false
			}
		}
		canWrite := admitWrite(state.Document.Permissions.Write)
		if len(state.State) == 0 && canWrite {
			state, err = h.yjs.Initialize(operationCtx, actor, id, state.Document.Revision)
			if err != nil {
				fail("", err)
				return false
			}
		}
		graphWritable = state.Document.ReadOnlyReason == nil
		if canWrite && !state.Document.Permissions.Write {
			canWrite = admitWrite(false)
		}
		state.Document.Permissions.Write = state.Document.Permissions.Write && canWrite
		if len(state.State) == 0 {
			return send(packet{Type: "yjs_migration_required", YjsState: &state, ActorID: actor.ID})
		}
		initial := packet{Type: "yjs_snapshot", YjsState: &state, ActorID: actor.ID}
		// Only a transport rejoin may resume. An explicit resync, a missing
		// delta or a version restore must install a full authorized snapshot.
		if lastSeq < 0 && streaming && incremental && join.Resume != nil {
			batch, resumeErr := h.resumeScene(operationCtx, actor, state, join.Resume, positions)
			if resumeErr != nil {
				fail("", resumeErr)
				return false
			}
			if batch != nil {
				initial = packet{Type: "yjs_resume", YjsDelta: batch, Permissions: &state.Document.Permissions, ActorID: actor.ID}
			}
		}
		if streaming && initial.largeSnapshot() {
			// A WebSocket Pong cannot overtake the snapshot already in
			// the TCP send queue. Retain the 5s authorization checks.
			if !send(packet{Type: "yjs_loading", Opening: openingFor(state, join.Body), ActorID: actor.ID}) {
				return false
			}
			pingAfter = time.Now().Add(sceneDownloadTimeout)
		}
		if !send(initial) {
			return false
		}
		lastEpoch = state.Epoch
		lastSeq = state.CommitSeq
		lastRevision = state.Document.Revision
		return send(packet{Type: "heartbeat", Permissions: &state.Document.Permissions, Revision: int64(state.Document.Revision), ActorID: actor.ID})
	}
	wake, unsubscribe := h.subscribe(id)
	defer unsubscribe()
	if !syncHead(true, true) {
		return
	}
	if r := join.Recovery; r != nil {
		switch r.Reason {
		case "peer_close", "watchdog", "socket_error", "access_expired":
			if r.ElapsedMS >= 0 && r.LastFrameAgeMS >= 0 && r.Pending >= 0 {
				log.Info("canvas.socket.recovered", "client_id", join.ClientID.String(), "client_reason", r.Reason, "recovery_ms", r.ElapsedMS, "last_frame_age_ms", r.LastFrameAgeMS, "pending", r.Pending)
			}
		}
	}
	log.Info("canvas.socket.join", "client_id", join.ClientID.String(), "commit_seq", int64(lastSeq))
	// The durable command loop can wait on a database lock. Keep the latest
	// volatile preview flowing independently, using the seat already admitted
	// by syncHead. The worker never reads a document or commits an edit.
	presenceCtx, stopPresence := context.WithCancel(ctx)
	presenceDone := make(chan struct{})
	go func(actor uuid.UUID, wake chan struct{}) {
		defer close(presenceDone)
		h.consumePresence(presenceCtx, id, actor, join.ClientID, wake, cursors, suppressEcho, send)
	}(actorID, presenceWake)
	defer func() {
		stopPresence()
		<-presenceDone
	}()
	// Presence snapshots are volatile room hints; avoid per-broadcast authority
	// RPC storms (O(N^2) under active cursors). Revocation is enforced on every
	// heartbeat, sync request, wake, and write command.
	sendPresence := func() bool {
		peers, capacity := h.presenceSnapshot(id, join.ClientID)
		return send(packet{Type: "yjs_presence", Presence: peers, EditorCapacity: &capacity, MovePreview: true})
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-presenceSuperseded:
			finish("superseded", 0)
			return
		case <-presenceWake:
			if !sendPresence() {
				return
			}
		case <-wake:
			if !syncHead(false, !canReuseWakeAuth()) {
				return
			}
		case <-syncRequests:
			if !syncHead(true, true) {
				return
			}
		case <-ticker.C:
			if !time.Now().Before(pingAfter) {
				pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				err := conn.Ping(pingCtx)
				cancel()
				if err != nil {
					finish("ping_failed", int(websocket.CloseStatus(err)))
					return
				}
			}
			if !syncHead(false, true) {
				return
			}
			h.updatePresence(id, actorID, join.ClientID, presenceWake, nil)
		case msg := <-messages:
			actor, err := authorize()
			if err != nil {
				if !fail(msg.OpID, err) {
					return
				}
				continue
			}
			switch msg.Type {
			case "yjs_history":
				var input struct {
					Before application.Revision `json:"before"`
				}
				if !decodeYjsBody(msg.Body, &input) {
					send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"})
					continue
				}
				versions, err := h.yjs.Versions(operationCtx, actor, id, input.Before)
				if err != nil {
					if !fail(msg.OpID, err) {
						return
					}
					continue
				}
				if !send(packet{Type: "yjs_history", OpID: msg.OpID, YjsVersions: versions}) {
					return
				}
			case "yjs_version":
				var input struct {
					ID uuid.UUID `json:"id"`
				}
				if !decodeYjsBody(msg.Body, &input) || input.ID == uuid.Nil {
					send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"})
					continue
				}
				document, err := h.yjs.Version(operationCtx, actor, id, input.ID)
				if err != nil {
					if !fail(msg.OpID, err) {
						return
					}
					continue
				}
				if !send(packet{Type: "yjs_version", OpID: msg.OpID, Document: &document}) {
					return
				}
			case "yjs_restore":
				var input application.YjsRestore
				if !decodeYjsBody(msg.Body, &input) || input.SessionID != join.ClientID || input.ID.String() != msg.OpID {
					send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"})
					continue
				}
				var result application.YjsRestoreResult
				replay, err := h.yjs.ResolveRestore(operationCtx, actor, id, input)
				if err == nil && replay != nil {
					result = *replay
				} else if err == nil {
					if !accessWritable || !seatWritable {
						err = errReadOnly
					} else {
						result, err = h.yjs.RestoreVersion(operationCtx, actor, id, input)
					}
				}
				if err != nil {
					if !fail(msg.OpID, err) {
						return
					}
					continue
				}
				h.Notify(id)
				if !syncHead(true, false) || !send(packet{Type: "yjs_restore_ack", OpID: msg.OpID, YjsRestore: &result}) {
					return
				}

			case "yjs_initialize":
				if !accessWritable || !seatWritable {
					if !fail(msg.OpID, errReadOnly) {
						return
					}
					continue
				}
				var input struct {
					Revision application.Revision `json:"revision"`
				}
				if !decodeYjsBody(msg.Body, &input) {
					send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"})
					continue
				}
				_, err := h.yjs.Initialize(operationCtx, actor, id, input.Revision)
				if err != nil {
					if !fail(msg.OpID, err) {
						return
					}
					continue
				}
				h.Notify(id)
				if !syncHead(true, false) {
					return
				}
			case "yjs_submit", "yjs_resolve":
				var input application.YjsUpdate
				if !decodeYjsBody(msg.Body, &input) || input.SessionID != join.ClientID || input.UpdateID.String() != msg.OpID {
					send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"})
					continue
				}
				var receipt *application.YjsReceipt
				if msg.Type == "yjs_submit" && accessWritable && seatWritable {
					// Submit already resolves the immutable receipt before preparing
					// an edit, and rechecks under the document lock at commit.
					input.RequireGuard = true
					var result application.YjsReceipt
					result, err = h.yjs.Submit(operationCtx, actor, id, input)
					receipt = &result
				} else {
					// A downgraded session can still recover an earlier receipt.
					receipt, err = h.yjs.Resolve(operationCtx, actor, id, input)
					if err == nil && receipt == nil && msg.Type == "yjs_submit" {
						err = errReadOnly
					}
				}
				if err != nil {
					if !fail(msg.OpID, err) {
						return
					}
					continue
				}
				// Peers can catch up as soon as the commit is durable, even if the
				// sender disconnects or waits on its own projection. The sender
				// already reads the authorized head below before its receipt.
				accepted := receipt != nil && receipt.Status == application.YjsReceiptStatusAccepted
				if accepted {
					h.notifyExcept(id, wake)
				}
				if !syncHead(!incremental, false) {
					return
				}
				if receipt == nil {
					if !send(packet{Type: "yjs_not_found", OpID: msg.OpID}) {
						return
					}
					continue
				}
				if accepted && lastEpoch == receipt.Epoch && lastSeq < receipt.CommitSeq {
					// A retryable head-read error leaves this socket behind.
					h.Notify(id)
				} else if !accepted {
					log.Warn("canvas.save.rejected", "update_id", receipt.UpdateID, "epoch", receipt.Epoch, "code", receipt.Code, "commit_seq", receipt.CommitSeq)
				}
				if !send(packet{Type: "yjs_ack", OpID: msg.OpID, YjsReceipt: receipt}) {
					return
				}
			default:
				if !send(packet{Type: "error", OpID: msg.OpID, Status: 422, Code: "invalid_message"}) {
					return
				}
			}
		}
	}
}
func decodeYjsBody(body []byte, target any) bool {
	if !json.Valid(body) {
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return false
	}
	return decoder.Decode(new(any)) == io.EOF
}
