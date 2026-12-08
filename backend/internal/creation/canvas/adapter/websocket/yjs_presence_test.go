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
		leave               func()
	}
	clients := make([]connection, projectEditorLimit+8)
	var admitted atomic.Int32
	var group sync.WaitGroup
	for i := range clients {
		group.Go(func() {
			c := &clients[i]
			c.room, c.actor, c.client = rooms[i%2], uuid.New(), uuid.New()
			_, leave, ok := h.joinPresence(c.room, project, c.actor, c.client)
			if !ok {
				t.Error("read access should remain available at capacity")
				return
			}
			c.leave = leave
			if h.setPresenceWritable(c.room, c.client, true) {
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
	_, closeSibling, ok := h.joinPresence(siblingRoom, project, winner.actor, siblingClient)
	if !ok || !h.setPresenceWritable(siblingRoom, siblingClient, true) {
		t.Fatal("same account should share its project seat")
	}
	winner.leave()
	if h.setPresenceWritable(waiting.room, waiting.client, true) {
		t.Fatal("a sibling tab still owns the seat")
	}
	closeSibling()
	if !h.setPresenceWritable(waiting.room, waiting.client, true) {
		t.Fatal("disconnect should release the seat for a waiting editor")
	}
	h.setPresenceWritable(waiting.room, waiting.client, false)
	_, capacity := h.presenceSnapshot(waiting.room, waiting.client)
	if capacity.Count != projectEditorLimit-1 || capacity.Waiting {
		t.Fatalf("revocation should release the seat: %+v", capacity)
	}
}
