package websocket

import (
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

func TestProjectEditorSeatsAcrossCanvasRooms(t *testing.T) {
	h := &Handler{}
	project := uuid.New()
	rooms := []uuid.UUID{uuid.New(), uuid.New()}
	type connection struct {
		room, actor, client uuid.UUID
		wake                chan struct{}
		leave               func()
	}
	clients := make([]connection, projectEditorLimit+8)
	var admitted atomic.Int32
	var group sync.WaitGroup
	for i := range clients {
		group.Go(func() {
			c := &clients[i]
			c.room, c.actor, c.client = rooms[i%2], uuid.New(), uuid.New()
			wake, _, leave, ok := h.joinPresence(c.room, project, c.actor, c.client)
			if !ok {
				t.Error("read access should remain available at capacity")
				return
			}
			c.wake = wake
			c.leave = leave
			if h.setPresenceWritable(c.room, c.client, c.wake, true) {
				admitted.Add(1)
			}
		})
	}
	group.Wait()
	if got := admitted.Load(); got != projectEditorLimit {
		t.Fatalf("admitted %d editors, want %d", got, projectEditorLimit)
	}
	var winner, waiting connection
	for _, c := range clients {
		_, capacity := h.presenceSnapshot(c.room, c.client)
		if capacity.Waiting {
			waiting = c
		} else {
			winner = c
		}
	}
	siblingRoom, siblingClient := uuid.New(), uuid.New()
	siblingWake, _, closeSibling, ok := h.joinPresence(siblingRoom, project, winner.actor, siblingClient)
	if !ok || !h.setPresenceWritable(siblingRoom, siblingClient, siblingWake, true) {
		t.Fatal("same account should share its project seat")
	}
	winner.leave()
	if h.setPresenceWritable(waiting.room, waiting.client, waiting.wake, true) {
		t.Fatal("a sibling tab still owns the seat")
	}
	closeSibling()
	if !h.setPresenceWritable(waiting.room, waiting.client, waiting.wake, true) {
		t.Fatal("disconnect should release the seat for a waiting editor")
	}
	h.setPresenceWritable(waiting.room, waiting.client, waiting.wake, false)
	_, capacity := h.presenceSnapshot(waiting.room, waiting.client)
	if capacity.Count != projectEditorLimit-1 || capacity.Waiting {
		t.Fatalf("revocation should release the seat: %+v", capacity)
	}
}

func TestSameActorReconnectSupersedesStalePresenceAndBlocksCrossActor(t *testing.T) {
	h := &Handler{}
	room, project, actor, other, client := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()

	wake1, superseded1, leave1, ok := h.joinPresence(room, project, actor, client)
	if !ok {
		t.Fatal("initial joinPresence should succeed")
	}
	if !h.setPresenceWritable(room, client, wake1, true) {
		t.Fatal("initial editor seat should be admitted")
	}

	// Cross-actor collision using the same client ID must be rejected.
	if _, _, _, ok := h.joinPresence(room, project, other, client); ok {
		t.Fatal("different actor must not supersede another actor's active client")
	}

	// Same actor reconnecting with the same client ID supersedes the stale socket cleanly.
	wake2, superseded2, leave2, ok := h.joinPresence(room, project, actor, client)
	if !ok {
		t.Fatal("same actor reconnect should supersede stale presence instead of failing")
	}
	select {
	case <-superseded1:
	default:
		t.Fatal("stale presence superseded channel must be closed immediately")
	}
	select {
	case <-superseded2:
		t.Fatal("fresh presence must not be marked superseded")
	default:
	}

	// Calling the stale socket's deferred leave must not remove the fresh socket.
	leave1()
	if !h.setPresenceWritable(room, client, wake2, true) {
		t.Fatal("fresh socket should acquire editor seat cleanly after stale leave")
	}
	// A stale socket finishing an in-flight authorize() must not revoke its successor's seat.
	if h.setPresenceWritable(room, client, wake1, false) {
		t.Fatal("superseded socket must not gain or mutate write state")
	}
	peers, capacity := h.presenceSnapshot(room, client)
	if len(peers) != 1 || capacity.Count != 1 {
		t.Fatalf("expected 1 active peer and 1 editor seat, got peers=%d cap=%+v", len(peers), capacity)
	}
	leave2()
	// Calling setPresenceWritable after room teardown must not panic.
	if h.setPresenceWritable(room, client, wake1, false) {
		t.Fatal("torn-down room must reject write updates safely")
	}
	peers, capacity = h.presenceSnapshot(room, client)
	if len(peers) != 0 || capacity.Count != 0 {
		t.Fatalf("expected clean room teardown after leave2, got peers=%d cap=%+v", len(peers), capacity)
	}
}
