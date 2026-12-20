package websocket

import (
	"context"
	"errors"
	"math"
	"time"

	"github.com/google/uuid"
)

const projectEditorLimit = 8
const presenceLifetime = 15 * time.Second

type editorCapacity struct {
	Count   int  `json:"count"`
	Limit   int  `json:"limit"`
	Waiting bool `json:"waiting"`
	// Echo only this connection's ticket when it is first to fit media
	// bounds. Zero advertises support, never a grant of write permission.
	MediaFit       uint32 `json:"mediaFit"`
	OperationHints bool   `json:"operationHints,omitempty"`
	MoveOrigins    bool   `json:"moveOrigins,omitempty"`
}

// A hint invalidates the node's generation summary. Peers must resolve
// the binding through the authorized project API, never from a socket.
type operationHint struct {
	NodeID uuid.UUID `json:"nodeId"`
	Seq    uint32    `json:"seq"`
}

type presenceActivity struct {
	Kind      string   `json:"kind"`
	NodeIDs   []string `json:"nodeIds"`
	Positions []Cursor `json:"positions,omitempty"`
	Origins   []Cursor `json:"origins,omitempty"`
}

type presenceInput struct {
	Cursor       *Cursor           `json:"cursor"`
	Activity     *presenceActivity `json:"activity"`
	MediaFit     uint32            `json:"mediaFit,omitempty"`
	Operation    *operationHint    `json:"operation,omitempty"`
	suppressEcho bool
}

// Presence is a bounded ephemeral session value, never a business revision.
type Presence struct {
	ActorID   uuid.UUID         `json:"actorId"`
	ClientID  uuid.UUID         `json:"clientId"`
	Cursor    *Cursor           `json:"cursor"`
	Writable  bool              `json:"writable"`
	Activity  *presenceActivity `json:"activity,omitempty"`
	Operation *operationHint    `json:"operation,omitempty"`
	JoinedAt  time.Time         `json:"joinedAt"`
	UpdatedAt time.Time         `json:"updatedAt"`
}

// Cursor uses canvas world coordinates, independent of each viewer's camera.
type Cursor struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// UnmarshalJSON rejects omitted or null axes. A null cursor still clears
// the pointer because the enclosing input holds a *Cursor.
func (cursor *Cursor) UnmarshalJSON(data []byte) error {
	var point struct {
		X *float64 `json:"x"`
		Y *float64 `json:"y"`
	}
	if !decodeYjsBody(data, &point) || point.X == nil || point.Y == nil {
		return errors.New("invalid canvas world coordinates")
	}
	cursor.X, cursor.Y = *point.X, *point.Y
	return nil
}

type presenceEntry struct {
	Presence
	fitTicket  uint32
	fitOrder   uint64
	fitUntil   time.Time
	lastSeen   time.Time
	expired    bool
	waiting    bool
	wake       chan struct{}
	superseded chan struct{}
}
type projectPresence struct {
	editors map[uuid.UUID]int
	rooms   map[uuid.UUID]*presenceRoom
}

type presenceRoom struct {
	project  *projectPresence
	peers    map[uuid.UUID]presenceEntry
	watchers map[chan struct{}]struct{}
	nextFit  uint64
}

func (h *Handler) joinPresence(id, projectID, actor, client uuid.UUID) (chan struct{}, <-chan struct{}, func(), bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.presence == nil {
		h.presence = map[uuid.UUID]*presenceRoom{}
		h.projectPresence = map[uuid.UUID]*projectPresence{}
	}
	room := h.presence[id]
	if room == nil {
		if len(h.presence) >= 1000 {
			return nil, nil, func() {}, false
		}
		project := h.projectPresence[projectID]
		if project == nil {
			project = &projectPresence{editors: map[uuid.UUID]int{}, rooms: map[uuid.UUID]*presenceRoom{}}
			h.projectPresence[projectID] = project
		}
		room = &presenceRoom{project: project, peers: map[uuid.UUID]presenceEntry{}, watchers: map[chan struct{}]struct{}{}}
		h.presence[id] = room
		project.rooms[id] = room
	}
	if existing, exists := room.peers[client]; exists {
		// Reject cross-actor client ID collision, but allow the same authenticated
		// actor/client reconnecting after a half-open drop to cleanly supersede its
		// stale socket instead of failing with 429 presence_capacity.
		if existing.ActorID != actor {
			return nil, nil, func() {}, false
		}
		delete(room.watchers, existing.wake)
		room.setWritable(client, false)
		delete(room.peers, client)
		if existing.superseded != nil {
			close(existing.superseded)
		}
	}
	if len(room.watchers) >= 128 {
		return nil, nil, func() {}, false
	}
	wake := make(chan struct{}, 1)
	superseded := make(chan struct{})
	room.watchers[wake] = struct{}{}
	now := time.Now()
	room.peers[client] = presenceEntry{
		Presence:   Presence{ActorID: actor, ClientID: client, JoinedAt: now, UpdatedAt: now},
		lastSeen:   now,
		wake:       wake,
		superseded: superseded,
	}
	notifyPresence(room)
	return wake, superseded, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, active := room.watchers[wake]; !active {
			return
		}
		delete(room.watchers, wake)
		room.setWritable(client, false)
		delete(room.peers, client)
		notifyPresence(room)
		if len(room.watchers) == 0 {
			delete(h.presence, id)
			delete(room.project.rooms, id)
			if len(room.project.rooms) == 0 {
				delete(h.projectPresence, projectID)
			}
		}
	}, true
}

// setPresenceWritable admits a distinct account atomically across the project's
// live canvas rooms. Other tabs of an admitted account share the same seat.
// The caller's wake channel identifies the socket instance so a superseded
// connection can never panic on a torn-down room or corrupt its successor's seat.
func (h *Handler) setPresenceWritable(id, client uuid.UUID, wake chan struct{}, eligible bool) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := h.presence[id]
	if room == nil {
		return false
	}
	entry, ok := room.peers[client]
	if !ok || (wake != nil && entry.wake != wake) {
		return false
	}
	return room.setWritable(client, eligible)
}

func (room *presenceRoom) setWritable(client uuid.UUID, eligible bool) bool {
	entry, ok := room.peers[client]
	if !ok {
		return false
	}
	editors := room.project.editors
	writable := eligible && (editors[entry.ActorID] > 0 || len(editors) < projectEditorLimit)
	waiting := eligible && !writable
	if entry.Writable == writable && entry.waiting == waiting {
		return writable
	}
	count := len(editors)
	if entry.Writable && !writable {
		editors[entry.ActorID]--
		if editors[entry.ActorID] == 0 {
			delete(editors, entry.ActorID)
		}
	}
	if !entry.Writable && writable {
		editors[entry.ActorID]++
	}
	entry.Writable, entry.waiting = writable, waiting
	if !writable {
		entry.Operation = nil
	}
	if !writable {
		entry.fitTicket = 0
	}
	if !writable && entry.Activity != nil && entry.Activity.Kind != "select" {
		entry.Activity = nil
	}
	room.peers[client] = entry
	if count != len(editors) {
		for _, sibling := range room.project.rooms {
			notifyPresence(sibling)
		}
	} else {
		notifyPresence(room)
	}
	return writable
}

func notifyPresence(room *presenceRoom) {
	notifyPresenceExcept(room, nil)
}

func notifyPresenceExcept(room *presenceRoom, skip chan struct{}) {
	for wake := range room.watchers {
		if wake == skip {
			continue
		}
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

// A one-slot mailbox coalesces drag samples during the cooldown. Never keep a
// backlog of intermediate coordinates ahead of a release or cancellation.
func (h *Handler) consumePresence(ctx context.Context, id, actor, client uuid.UUID, wake chan struct{}, cursors <-chan incoming, suppressEcho bool, send func(packet) bool) {
	for {
		select {
		case <-ctx.Done():
			return
		case msg, ok := <-cursors:
			if !ok || ctx.Err() != nil {
				return
			}
			input := presenceInput{suppressEcho: suppressEcho}
			if !decodeYjsBody(msg.Body, &input) || !h.updatePresence(id, actor, client, wake, &input) {
				if !send(packet{Type: "error", Status: 422, Code: "invalid_presence"}) {
					return
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(80 * time.Millisecond):
		}
	}
}

func (h *Handler) updatePresence(id, actor, client uuid.UUID, wake chan struct{}, input *presenceInput) bool {
	if input != nil && !input.valid() {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	room := h.presence[id]
	if room == nil {
		return false
	}
	entry, ok := room.peers[client]
	if !ok || entry.ActorID != actor || entry.wake != wake {
		return false
	}
	now := time.Now()
	changed := entry.expired || now.Sub(entry.lastSeen) > presenceLifetime
	if changed {
		entry.fitTicket = 0
	}
	fitChanged := false
	if entry.fitTicket != 0 && !entry.fitUntil.IsZero() && !now.Before(entry.fitUntil) {
		// A browser may answer a ping while the page itself is frozen.
		entry.fitTicket = 0
		changed, fitChanged = true, true
	}
	entry.lastSeen, entry.expired = now, false
	if input != nil {
		// A decode on two pages can discover the same stale aspect ratio.
		// Queue only pages that actually have corrections. Cursor updates
		// keep their place and neither a heartbeat nor a reader can join.
		if entry.Writable && entry.fitTicket != input.MediaFit {
			entry.fitTicket = input.MediaFit
			entry.fitUntil = time.Time{}
			fitChanged = true
			if input.MediaFit != 0 {
				room.nextFit++
				entry.fitOrder = room.nextFit
			}
		}
		entry.UpdatedAt = now
		entry.Cursor = input.Cursor
		entry.Activity = input.Activity
		if entry.Writable {
			entry.Operation = input.Operation
		}
		if !entry.Writable && entry.Activity != nil && entry.Activity.Kind != "select" {
			entry.Activity = nil
		}
		changed = true
	} else {
		// Heartbeats renew liveness, not gesture priority. Publish only
		// transitions so idle clients do not rebroadcast the entire room.
		for id, peer := range room.peers {
			if id != client && !peer.expired && now.Sub(peer.lastSeen) > presenceLifetime {
				peer.expired = true
				room.peers[id] = peer
				changed = true
			}
		}
	}
	room.peers[client] = entry
	if changed {
		// The origin already painted the gesture. Other tabs (including the
		// same account) still receive it, and membership changes reach all.
		var skip chan struct{}
		if input != nil && input.suppressEcho && !fitChanged {
			skip = wake
		}
		notifyPresenceExcept(room, skip)
	}
	return true
}

func (cursor Cursor) valid() bool {
	return math.Abs(cursor.X) <= 1e7 && math.Abs(cursor.Y) <= 1e7
}

func (input presenceInput) valid() bool {
	if hint := input.Operation; hint != nil && (hint.NodeID == uuid.Nil || hint.Seq == 0) {
		return false
	}
	if input.Cursor != nil && !input.Cursor.valid() {
		return false
	}
	activity := input.Activity
	if activity == nil {
		return true
	}
	switch activity.Kind {
	case "select", "move", "resize", "edit", "connect":
	default:
		return false
	}
	if len(activity.NodeIDs) == 0 || len(activity.NodeIDs) > 12 {
		return false
	}
	if activity.Origins != nil && activity.Positions == nil {
		return false
	}
	for _, points := range [][]Cursor{activity.Positions, activity.Origins} {
		if points == nil {
			continue
		}
		if activity.Kind != "move" || len(points) != len(activity.NodeIDs) {
			return false
		}
		for _, point := range points {
			if !point.valid() {
				return false
			}
		}
	}
	seen := make(map[string]struct{}, len(activity.NodeIDs))
	for _, id := range activity.NodeIDs {
		if _, duplicate := seen[id]; id == "" || len(id) > 128 || duplicate {
			return false
		}
		seen[id] = struct{}{}
	}
	return true
}

func (h *Handler) presenceSnapshot(id, client uuid.UUID) ([]Presence, editorCapacity) {
	h.mu.Lock()
	defer h.mu.Unlock()
	peers := []Presence{}
	capacity := editorCapacity{Limit: projectEditorLimit, OperationHints: true, MoveOrigins: true}
	if room := h.presence[id]; room != nil {
		capacity.Count = len(room.project.editors)
		capacity.Waiting = room.peers[client].waiting
		var first uint64
		var fitting uuid.UUID
		now := time.Now()
		for page, entry := range room.peers {
			if !entry.expired && now.Sub(entry.lastSeen) <= presenceLifetime {
				peers = append(peers, entry.Presence)
				if entry.fitTicket != 0 && entry.Writable && (entry.fitUntil.IsZero() || now.Before(entry.fitUntil)) && (first == 0 || entry.fitOrder < first) {
					first, fitting = entry.fitOrder, page
				}
			}
		}
		if first != 0 && fitting == client {
			owner := room.peers[client]
			if owner.fitUntil.IsZero() {
				owner.fitUntil = now.Add(presenceLifetime)
				room.peers[client] = owner
			}
			capacity.MediaFit = owner.fitTicket
		}
	}
	return peers, capacity
}
