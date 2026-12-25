package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// streamStudio invalidates projections only. Every connection starts with a
// resync so a lost or coalesced notification never requires replaying writes.
func (c Creation) streamStudio(g *gin.Context, p uuid.UUID, events *pg.StudioEvents) {
	ctx, cancel := context.WithTimeout(g.Request.Context(), 10*time.Minute)
	defer cancel()
	actor := identityhttp.Principal(g)
	var progress scriptpg.BookProgress
	check := func(name string) error {
		return c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := c.readScope(ctx, tx, actor, actor.ScopeID, p, false); err != nil {
				return err
			}
			if name == "tasks" || name == "heartbeat" {
				return nil
			}
			var err error
			progress, err = scriptpg.CurrentBookProgress(tx, p)
			return err
		})
	}
	if err := check("resync"); err != nil {
		creationProblem(g, err)
		return
	}
	changes, leave := events.Subscribe(c.Runtime.DB, p)
	defer leave()
	g.Header("Content-Type", "text/event-stream")
	g.Header("Cache-Control", "private, no-store")
	g.Header("X-Accel-Buffering", "no")
	send := func(name string) bool {
		body := []byte("{}")
		if name == "resync" || name == "analysis" || name == "book" {
			body, _ = json.Marshal(progress)
		}
		_, err := fmt.Fprintf(g.Writer, "event: %s\ndata: %s\n\n", name, body)
		g.Writer.Flush()
		return err == nil
	}
	if !send("resync") {
		return
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		var event string
		select {
		case <-ctx.Done():
			return
		case <-heartbeat.C:
			event = "heartbeat"
		case event = <-changes:
			select {
			case <-ctx.Done():
				return
			case <-time.After(350 * time.Millisecond):
			}
		}
		if err := check(event); err != nil {
			if errors.Is(err, domain.ErrForbidden) || errors.Is(err, identity.ErrForbidden) || errors.Is(err, identity.ErrSessionInvalid) {
				send("revoked")
			}
			return
		}
		if !send(event) {
			return
		}
	}
}
