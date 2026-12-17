package websocket

import (
	"math"
	"time"

	"github.com/google/uuid"
)

const projectEditorLimit = 8

type editorCapacity struct {
	Count   int  `json:"count"`
	Limit   int  `json:"limit"`
	Waiting bool `json:"waiting"`
}

type presenceActivity struct {
	Kind    string   `json:"kind"`
	NodeIDs []string `json:"nodeIds"`
}

type presenceInput struct {
	Cursor   *Cursor           `json:"cursor"`
	Activity *presenceActivity `json:"activity"`
}

// Presence is a bounded ephemeral session value, never a business revision.
type Presence struct {
	ActorID   uuid.UUID         `json:"actorId"`
	ClientID  uuid.UUID         `json:"clientId"`
	Cursor    *Cursor           `json:"cursor"`
	Writable  bool              `json:"writable"`
	Activity  *presenceActivity `json:"activity,omitempty"`
	JoinedAt  time.Time         `json:"joinedAt"`
	UpdatedAt time.Time         `json:"updatedAt"`
}

// Cursor uses canvas world coordinates, independent of each viewer's camera.
type Cursor struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type presenceEntry struct {
	Presence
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
	for wake := range room.watchers {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}
func (h *Handler) updatePresence(id, actor, client uuid.UUID, input *presenceInput) bool {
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
	if !ok || entry.ActorID != actor {
		return false
	}
	if input != nil {
		entry.Cursor = input.Cursor
		entry.Activity = input.Activity
		if !entry.Writable && entry.Activity != nil && entry.Activity.Kind != "select" {
			entry.Activity = nil
		}
	}
	entry.UpdatedAt = time.Now()
	room.peers[client] = entry
	notifyPresence(room)
	return true
}

func (input presenceInput) valid() bool {
	if cursor := input.Cursor; cursor != nil && (math.IsNaN(cursor.X) || math.IsNaN(cursor.Y) || math.IsInf(cursor.X, 0) || math.IsInf(cursor.Y, 0) || math.Abs(cursor.X) > 1e7 || math.Abs(cursor.Y) > 1e7) {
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
	capacity := editorCapacity{Limit: projectEditorLimit}
	if room := h.presence[id]; room != nil {
		capacity.Count = len(room.project.editors)
		capacity.Waiting = room.peers[client].waiting
		for _, entry := range room.peers {
			if time.Since(entry.UpdatedAt) <= 15*time.Second {
				peers = append(peers, entry.Presence)
			}
		}
	}
	return peers, capacity
}
