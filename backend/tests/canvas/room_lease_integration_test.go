package canvas_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

func TestProjectRoomElectionAndWriteFence(t *testing.T) {
	f := newLiveFixture(t)
	ctx := t.Context()
	store := canvasStore(f.db)
	require.NoError(t, store.CheckRoomAccess(ctx))
	project := f.doc.ProjectID
	docID := f.doc.ID
	t.Cleanup(func() {
		require.NoError(t, f.db.Exec("DELETE FROM canvas.room_lease WHERE project_id=?", project).Error)
	})
	var owners [8]canvas.RoomOwner
	var attempts [8]canvas.RoomOwner
	var errs [8]error
	var wg sync.WaitGroup
	for i := range owners {
		attempts[i] = canvas.RoomOwner{Replica: []string{"alpha", "beta"}[i%2], Token: uuid.New()}
		wg.Go(func() { owners[i], errs[i] = store.ClaimRoom(ctx, project, attempts[i], 6*time.Second) })
	}
	wg.Wait()
	var elected int
	for i, v := range owners {
		require.NoError(t, errs[i])
		require.Equal(t, owners[0], v)
		if v == attempts[i] {
			elected++
		}
	}
	require.Equal(t, 1, elected)
	previous := owners[0]
	require.NoError(t, store.RenewRoom(ctx, project, previous.Token, 6*time.Second))
	old := canvas.WithRoomFence(ctx, project, previous.Token)
	_, err := store.LoadYjs(old, f.actor, docID)
	require.NoError(t, err)
	require.NoError(t, f.db.Exec("UPDATE canvas.room_lease SET expires_at=clock_timestamp() - interval '1 second' WHERE project_id=?", project).Error)
	require.ErrorIs(t, store.RenewRoom(ctx, project, previous.Token, 6*time.Second), canvas.ErrRoomLost)
	next := canvas.RoomOwner{Replica: previous.Replica, Token: uuid.New()}
	got, err := store.ClaimRoom(ctx, project, next, 6*time.Second)
	require.NoError(t, err)
	require.Equal(t, next, got)
	require.NoError(t, store.ReleaseRoom(context.WithoutCancel(ctx), project, previous.Token))
	_, written, err := store.CommitPositions(old, f.actor, canvas.PositionBase{YjsBinding: canvas.YjsBinding{DocumentID: docID}}, canvas.YjsUpdate{}, canvas.PositionCandidate{})
	require.ErrorIs(t, err, canvas.ErrRoomLost)
	require.False(t, written)
	_, err = store.LoadYjs(old, f.actor, docID)
	require.ErrorIs(t, err, canvas.ErrRoomLost)
	_, err = store.LoadYjs(canvas.WithRoomFence(ctx, uuid.New(), next.Token), f.actor, docID)
	require.ErrorIs(t, err, canvas.ErrRoomLost)
	_, err = store.LoadYjs(canvas.WithRoomFence(ctx, project, next.Token), f.actor, docID)
	require.NoError(t, err)
	require.NoError(t, store.ReleaseRoom(ctx, project, next.Token))
	require.ErrorIs(t, store.RenewRoom(ctx, project, next.Token, 6*time.Second), canvas.ErrRoomLost)
}
