package websocket

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

type leaseFixture struct {
	mu       sync.Mutex
	project  uuid.UUID
	owner    application.RoomOwner
	grants   int
	renewals int
	lost     bool
}

func (s *leaseFixture) DocumentProject(context.Context, uuid.UUID) (uuid.UUID, error) {
	return s.project, nil
}
func (s *leaseFixture) ClaimRoom(_ context.Context, _ uuid.UUID, c application.RoomOwner, _ time.Duration) (application.RoomOwner, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.owner.Token == uuid.Nil {
		s.grants++
		s.owner = c
	}
	return s.owner, nil
}
func (s *leaseFixture) RenewRoom(ctx context.Context, _ uuid.UUID, token uuid.UUID, _ time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.renewals++
	if s.lost || token != s.owner.Token {
		return application.ErrRoomLost
	}
	return ctx.Err()
}
func (s *leaseFixture) ReleaseRoom(_ context.Context, _ uuid.UUID, token uuid.UUID) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if token == s.owner.Token {
		s.owner = application.RoomOwner{}
	}
	return nil
}

func TestProjectRoomsConfiguration(t *testing.T) {
	fixture := &leaseFixture{}
	router, err := NewRoomRouter(t.Context(), fixture, "", "")
	require.NoError(t, err)
	require.Nil(t, router)
	for _, test := range [][2]string{
		{"a", "a=http://one:99999,b=http://two"}, {"a", "a=http://one:,b=http://two"}, {"a", ""}, {"", "a=http://one,b=http://two"}, {"a", "b=http://two,c=http://three"},
		{"a", "a=ftp://untrusted,b=http://two"}, {"a", "a=http://one,b=http://two/forward"},
		{"a", "a=http://one,b=http://two?x"}, {"a", "a=http://one,b=http://two#path"},
		{"a", "a=http://one,b=http://user@host"}, {"a", "a=http://one,a=http://two"},
		{"a", "a=http://one,b=http://one/"}, {"a", "a=http://one,b=http://:1234"},
	} {
		_, err := NewRoomRouter(t.Context(), fixture, test[0], test[1])
		require.Error(t, err)
	}
}
func TestProjectRoomsShareRenewAndCancel(t *testing.T) {
	f := &leaseFixture{project: uuid.New()}
	router, err := NewRoomRouter(t.Context(), f, "a", "a=http://one,b=http://two")
	require.NoError(t, err)
	router.ttl = 240 * time.Millisecond
	var clients [12]*liveProject
	var wg sync.WaitGroup
	for i := range clients {
		wg.Go(func() { clients[i] = router.acquire(f.project) })
	}
	wg.Wait()
	for _, client := range clients {
		<-client.ready
		require.Same(t, clients[0], client)
		require.NoError(t, client.err)
	}
	first := clients[0]
	project, token, ok := application.ReadRoomFence(first.ctx)
	require.True(t, ok)
	require.Equal(t, f.project, project)
	require.NotEqual(t, uuid.Nil, token)
	for _, client := range clients[1:] {
		router.release(client)
	}
	require.Eventually(t, func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.renewals >= 2 }, 2*time.Second, 10*time.Millisecond)
	f.mu.Lock()
	f.lost = true
	f.mu.Unlock()
	select {
	case <-first.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("lost room did not close")
	}
	router.release(first)
	require.Eventually(t, func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.owner.Token == uuid.Nil }, time.Second, 10*time.Millisecond)
}
func TestProjectRoomsForwardOnceOnlyToConfiguredOwner(t *testing.T) {
	called := make(chan *http.Request, 2)
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called <- r.Clone(context.Background())
		w.WriteHeader(http.StatusNoContent)
	}))
	defer peer.Close()
	f := &leaseFixture{project: uuid.New(), owner: application.RoomOwner{Token: uuid.New(), Replica: "b"}}
	router, err := NewRoomRouter(t.Context(), f, "a", "a=http://one,b="+peer.URL)
	require.NoError(t, err)
	handler := NewHandler(nil, "https://ui.example").WithRooms(router)
	engine := gin.New()
	handler.Register(t.Context(), engine.Group("/api"))
	path := "/api/canvases/" + uuid.NewString() + "/live?yjs_stream=1"
	get := func(hop, origin string) int {
		r := httptest.NewRequestWithContext(t.Context(), "GET", path, nil)
		r.Header.Set("Origin", origin)
		r.Header.Set("Upgrade", "websocket")
		r.Header.Set("Connection", "Upgrade")
		if hop != "" {
			r.Header.Set(roomHop, hop)
		}
		rr := httptest.NewRecorder()
		engine.ServeHTTP(rr, r)
		return rr.Code
	}
	require.Equal(t, 403, get("", "https://another.example"))
	require.Equal(t, 204, get("", "https://ui.example"))
	r := <-called
	require.Equal(t, path, r.URL.RequestURI())
	require.Equal(t, "https://ui.example", r.Header.Get("Origin"))
	require.NotEmpty(t, r.Header.Get(roomHop))
	require.Equal(t, 503, get("1", "https://ui.example"))
	f.mu.Lock()
	f.owner.Replica = "https://unknown.example"
	f.mu.Unlock()
	require.Equal(t, 503, get("", "https://ui.example"))
	require.Empty(t, called)
}

func TestProjectRoomReloadReusesLeaseThenRetires(t *testing.T) {
	f := &leaseFixture{project: uuid.New()}
	r, err := NewRoomRouter(t.Context(), f, "a", "a=http://one,b=http://two")
	require.NoError(t, err)
	p := r.acquire(f.project)
	<-p.ready
	require.NoError(t, p.err)
	r.release(p)
	next := r.acquire(f.project)
	require.Same(t, p, next)
	require.NoError(t, next.ctx.Err())
	r.release(next)
	require.Eventually(t, func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.owner.Token == uuid.Nil && f.grants == 1 }, 2*time.Second, 10*time.Millisecond)
}
