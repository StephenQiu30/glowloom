package script_test

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestStudioStreamCommitReconnectAndRevoke(t *testing.T) {
	db, owner := scriptTestDB(t)
	actor, p := scriptActorProject(t, owner)
	_, other := scriptActorProject(t, owner)
	var denied atomic.Bool
	router := gin.New()
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}, Authorize: func(_ context.Context, _ *gorm.DB, a identity.Principal, _, project uuid.UUID, _ bool) error {
		if denied.Load() || a.ID != actor.ID || project != p {
			return identity.ErrForbidden
		}
		return nil
	}}
	c.RegisterCreation(router.Group("/api", func(g *gin.Context) { identityhttp.SetPrincipal(g, actor) }))
	server := httptest.NewServer(router)
	defer server.Close()
	client := server.Client()
	client.Timeout = 8 * time.Second
	open := func() (*http.Response, *bufio.Scanner) {
		req, err := http.NewRequestWithContext(t.Context(), "GET", server.URL+"/api/projects/"+p.String()+"/operations", nil)
		require.NoError(t, err)
		req.Header.Set("Accept", "text/event-stream")
		res, err := client.Do(req)
		require.NoError(t, err)
		return res, bufio.NewScanner(res.Body)
	}
	next := func(scanner *bufio.Scanner) string {
		for scanner.Scan() {
			if strings.HasPrefix(scanner.Text(), "event: ") {
				return scanner.Text()
			}
		}
		t.Fatalf("stream ended: %v", scanner.Err())
		return ""
	}
	res, s := open()
	defer func(r *http.Response) { _ = r.Body.Close() }(res)
	require.Equal(t, "event: resync", next(s))
	require.Equal(t, "event: resync", next(s)) // LISTEN confirmed
	notify := func(id uuid.UUID, kind string) {
		require.NoError(t, owner.Exec("SELECT pg_notify('studio_change',?)", id.String()+"/"+kind).Error)
	}
	notify(other, "book")
	notify(p, "tasks")
	require.Equal(t, "event: tasks", next(s))
	_, input := sourceCommand()
	input.ProjectID = p
	sources := app.NewSourceService(scriptStore(db), &sourceObjects{data: make(map[string][]byte)}, time.Now)
	_, err := sources.Write(t.Context(), scriptActor(actor), input)
	require.NoError(t, err)
	require.Equal(t, "event: book", next(s))
	require.NoError(t, res.Body.Close())
	notify(p, "analysis")
	res, s = open()
	defer func(r *http.Response) { _ = r.Body.Close() }(res)
	require.Equal(t, "event: resync", next(s))
	denied.Store(true)
	notify(p, "tasks")
	require.Equal(t, "event: revoked", next(s))
}
