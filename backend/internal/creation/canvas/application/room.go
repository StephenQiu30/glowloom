package application

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// RoomOwner identifies one uninterrupted lease. Restarting a replica with
// the same name must not give its previous connections a new write grant.
type RoomOwner struct {
	Replica string
	Token   uuid.UUID
}

// ErrRoomLost prevents stale room owners from authorizing writes.
var ErrRoomLost = errors.New("canvas room lease lost")

type roomFence struct {
	project uuid.UUID
	token   uuid.UUID
}

type roomFenceKey struct{}

// WithRoomFence binds a server-selected project owner to a live connection.
// Browser data is never a source for the token.
func WithRoomFence(ctx context.Context, project, token uuid.UUID) context.Context {
	return context.WithValue(ctx, roomFenceKey{}, roomFence{project, token})
}

// ReadRoomFence distinguishes unleased command/API paths from live sockets.
func ReadRoomFence(ctx context.Context) (project, token uuid.UUID, ok bool) {
	fence, ok := ctx.Value(roomFenceKey{}).(roomFence)
	return fence.project, fence.token, ok
}
