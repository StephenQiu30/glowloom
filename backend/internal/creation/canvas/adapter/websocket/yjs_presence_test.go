package websocket

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestOperationHintIsVolatileAndWritableOnly(t *testing.T) {
	h := &Handler{}
	room, project, actor, page := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	wake, _, leave, ok := h.joinPresence(room, project, actor, page)
	if !ok {
		t.Fatal("join")
	}
	defer leave()
	hint := &operationHint{NodeID: uuid.New(), Seq: 1}
	check := func(want *operationHint) {
		t.Helper()
		peers, capability := h.presenceSnapshot(room, page)
		if !capability.OperationHints || len(peers) != 1 || peers[0].Operation != want {
			t.Fatalf("unexpected operation hint: %+v", peers)
		}
	}
	send := func(in *operationHint) bool {
		return h.updatePresence(room, actor, page, wake, &presenceInput{Operation: in})
	}
	if !send(hint) {
		t.Fatal("a reader may send cursor updates")
	}
	check(nil)
	if !h.setPresenceWritable(room, page, wake, true) || !send(hint) {
		t.Fatal("writer")
	}
	check(hint)
	if send(&operationHint{Seq: 1}) || send(&operationHint{NodeID: hint.NodeID}) {
		t.Fatal("incomplete hint accepted")
	}
	check(hint)
	h.setPresenceWritable(room, page, wake, false)
	check(nil)
}

func TestMediaFitWaitsForTheCurrentWritablePage(t *testing.T) {
	h := &Handler{}
	room, project := uuid.New(), uuid.New()
	type page struct {
		actor, id uuid.UUID
		wake      chan struct{}
		leave     func()
	}
	join := func(room uuid.UUID) page {
		a, id := uuid.New(), uuid.New()
		w, _, leave, ok := h.joinPresence(room, project, a, id)
		if !ok {
			t.Fatal("join")
		}
		t.Cleanup(leave)
		return page{a, id, w, leave}
	}
	a, b := join(room), join(room)
	for _, p := range []page{a, b} {
		if !h.setPresenceWritable(room, p.id, p.wake, true) {
			t.Fatal("seat")
		}
	}
	check := func(p page, want uint32) {
		t.Helper()
		_, c := h.presenceSnapshot(room, p.id)
		if c.MediaFit != want || c.Count > 2 || c.Waiting {
			t.Fatalf("unexpected turn %+v, want %d", c, want)
		}
	}
	request := func(p page, ticket uint32) {
		t.Helper()
		if !h.updatePresence(room, p.actor, p.id, p.wake, &presenceInput{MediaFit: ticket, suppressEcho: true}) {
			t.Fatal("request")
		}
	}
	// Only changes to the request bypass cursor echo suppression.
	select {
	case <-a.wake:
	default:
	}
	request(a, 7)
	select {
	case <-a.wake:
	default:
		t.Fatal("owner did not receive the turn")
	}
	request(a, 7)
	select {
	case <-a.wake:
		t.Fatal("ordinary cursor echoed")
	default:
	}
	request(b, 8)
	request(a, 7)
	check(a, 7)
	check(b, 0)
	// A frozen background page can still answer WebSocket pings. Its
	// automatic correction must not indefinitely block another editor.
	entry := h.presence[room].peers[a.id]
	entry.fitUntil = time.Now().Add(-time.Second)
	h.presence[room].peers[a.id] = entry
	h.updatePresence(room, a.actor, a.id, a.wake, nil)
	check(a, 0)
	check(b, 8)
	request(b, 0)
	request(a, 12)
	request(b, 13)
	check(a, 12)
	request(a, 0)
	check(b, 13)
	request(a, 9)
	h.setPresenceWritable(room, b.id, b.wake, false)
	check(a, 9)
	request(b, 10)
	check(b, 0)
	h.setPresenceWritable(room, b.id, b.wake, true)
	request(b, 11)
	a.leave()
	check(b, 11)
	if h.updatePresence(room, a.actor, a.id, a.wake, &presenceInput{MediaFit: 22}) {
		t.Fatal("closed page rejoined queue")
	}
}

func TestMediaFitDoesNotBlockASecondRoomOrSurviveExpiry(t *testing.T) {
	h := &Handler{}
	project, room, sibling := uuid.New(), uuid.New(), uuid.New()
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	for _, v := range []struct {
		room, client uuid.UUID
		ticket       uint32
	}{{room, a, 1}, {room, b, 2}, {sibling, c, 3}} {
		actor := uuid.New()
		w, _, leave, ok := h.joinPresence(v.room, project, actor, v.client)
		if !ok {
			t.Fatal("join")
		}
		t.Cleanup(leave)
		if !h.setPresenceWritable(v.room, v.client, w, true) || !h.updatePresence(v.room, actor, v.client, w, &presenceInput{MediaFit: v.ticket}) {
			t.Fatal("fit")
		}
	}
	if _, val := h.presenceSnapshot(sibling, c); val.MediaFit != 3 {
		t.Fatal("independent room blocked")
	}
	p := h.presence[room].peers[a]
	p.lastSeen = time.Now().Add(-2 * presenceLifetime)
	h.presence[room].peers[a] = p
	if _, val := h.presenceSnapshot(room, b); val.MediaFit != 2 {
		t.Fatal("expired page still owns the turn")
	}
	h.updatePresence(room, p.ActorID, a, p.wake, nil)
	if _, val := h.presenceSnapshot(room, a); val.MediaFit != 0 {
		t.Fatal("heartbeat revived an expired turn")
	}
}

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

func TestPresenceHeartbeatOnlyPublishesVisibilityChanges(t *testing.T) {
	h := &Handler{}
	room, project, actor, client := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	wake, _, leave, ok := h.joinPresence(room, project, actor, client)
	if !ok {
		t.Fatal("join failed")
	}
	defer leave()
	<-wake
	h.updatePresence(room, actor, client, wake, nil)
	select {
	case <-wake:
		t.Fatal("idle heartbeat woke the room")
	default:
	}
	h.updatePresence(room, actor, client, wake, &presenceInput{Cursor: &Cursor{X: 1}})
	select {
	case <-wake:
	default:
		t.Fatal("missed cursor update")
	}
}

func TestPresenceSelfEchoOptOutStillNotifiesSiblingTab(t *testing.T) {
	h := &Handler{}
	room, project, actor, client := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	wake, _, leave, _ := h.joinPresence(room, project, actor, client)
	defer leave()
	other, _, closeOther, _ := h.joinPresence(room, project, actor, uuid.New())
	defer closeOther()
	<-wake
	<-other
	if !h.updatePresence(room, actor, client, wake, &presenceInput{Cursor: &Cursor{X: 1}, suppressEcho: true}) {
		t.Fatal("cursor rejected")
	}
	if len(wake) != 0 || len(other) != 1 {
		t.Fatal("only the originating socket should skip the echo")
	}
	if !h.setPresenceWritable(room, client, wake, true) || len(wake) != 1 {
		t.Fatal("membership and permission changes must still reach the origin")
	}
}

func TestPresenceExpiryAndSupersededCursor(t *testing.T) {
	h := &Handler{}
	room, project, actor, client := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	old, _, closeOld, _ := h.joinPresence(room, project, actor, client)
	defer closeOld()
	current, _, leave, _ := h.joinPresence(room, project, actor, client)
	defer leave()
	if h.updatePresence(room, actor, client, old, &presenceInput{Cursor: &Cursor{X: 9}}) {
		t.Fatal("stale connection replaced the active cursor")
	}
	other, second := uuid.New(), uuid.New()
	wake, _, closeSecond, _ := h.joinPresence(room, project, other, second)
	defer closeSecond()
	<-wake
	entry := h.presence[room].peers[client]
	entry.lastSeen = time.Now().Add(-2 * presenceLifetime)
	h.presence[room].peers[client] = entry
	h.updatePresence(room, other, second, wake, nil)
	select {
	case <-wake:
	default:
		t.Fatal("expiry not published")
	}
	if peers, _ := h.presenceSnapshot(room, second); len(peers) != 1 {
		t.Fatal("expired peer remains")
	}
	h.updatePresence(room, actor, client, current, nil)
	select {
	case <-wake:
	default:
		t.Fatal("return not published")
	}
	if peers, _ := h.presenceSnapshot(room, second); len(peers) != 2 {
		t.Fatal("returning peer missing")
	}
}

func TestMovePreviewBoundToTargets(t *testing.T) {
	activity := &presenceActivity{Kind: "move", NodeIDs: []string{"a", "b"}, Positions: []Cursor{{X: 2}, {Y: -3}}}
	input := presenceInput{Activity: activity}
	if !input.valid() {
		t.Fatal("valid preview rejected")
	}
	activity.Kind = "select"
	if input.valid() {
		t.Fatal("positions allowed outside movement")
	}
	activity.Kind = "move"
	activity.Positions = activity.Positions[:1]
	if input.valid() {
		t.Fatal("incomplete preview accepted")
	}
	activity.Positions = append(activity.Positions, Cursor{X: 1e8})
	if input.valid() {
		t.Fatal("invalid coordinate accepted")
	}
}

func TestMovePreviewOriginOnlyWithMatchingCoordinates(t *testing.T) {
	for _, tt := range []struct {
		suffix string
		valid  bool
	}{
		{`,"positions":[{"x":100,"y":200}],"origins":[{"x":0,"y":0}]`, true},
		{`,"origins":[{"x":1,"y":2}]`, false},
		{`,"positions":[{"x":3,"y":4}],"origins":[]`, false},
		{`,"positions":[{"x":3,"y":4}],"origins":[{"x":1e8,"y":5}]`, false},
		{`,"positions":[{"x":3,"y":4}],"origins":[{"x":3}]`, false},
	} {
		body := `{"activity":{"kind":"move","nodeIds":["a"]` + tt.suffix + `}}`
		var input presenceInput
		if valid := decodeYjsBody([]byte(body), &input) && input.valid(); valid != tt.valid {
			t.Errorf("valid=%v, want %v: %s", valid, tt.valid, tt.suffix)
		}
	}
}

func TestMovePreviewRequiresExplicitWorldCoordinates(t *testing.T) {
	for _, point := range []string{"null", "{}", `{"x":1}`, `{"x":null,"y":2}`, `{"x":3,"y":4,"other":0}`} {
		var input presenceInput
		body := `{"activity":{"kind":"move","nodeIds":["a"],"positions":[` + point + `]}}`
		if decodeYjsBody([]byte(body), &input) && input.valid() {
			t.Fatalf("invalid preview point was treated as a position: %s", point)
		}
	}
	var input presenceInput
	body := `{"cursor":null,"activity":{"kind":"move","nodeIds":["a"],"positions":[{"x":0,"y":0}]}}`
	if !decodeYjsBody([]byte(body), &input) || !input.valid() || input.Cursor != nil || input.Activity.Positions[0] != (Cursor{}) {
		t.Fatal("explicit origin or cleared cursor rejected")
	}
}
