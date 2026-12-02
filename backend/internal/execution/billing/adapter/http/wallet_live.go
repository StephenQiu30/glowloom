package http

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// RegisterWalletLive registers the session-bound, same-origin wallet hint stream for the API lifetime.
func RegisterWalletLive(lifetime context.Context, group *gin.RouterGroup, origin string, client *redis.Client, authorize func(context.Context, *http.Request, uuid.UUID, string) error) {
	group.GET("/billing/wallet/live", func(c *gin.Context) {
		if origin == "" || c.GetHeader("Origin") != origin {
			httpapi.WriteProblem(c, 403, "origin_forbidden", nil)
			return
		}
		conn, err := websocket.Accept(c.Writer, c.Request, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
		if err != nil {
			return
		}
		defer func() { _ = conn.CloseNow() }()
		conn.SetReadLimit(2048)
		var open struct {
			Scope uuid.UUID `json:"scope_id"`
			CSRF  string    `json:"csrf_token"`
		}
		hello, end := context.WithTimeout(lifetime, 5*time.Second)
		err = wsjson.Read(hello, conn, &open)
		end()
		authorized := func(ctx context.Context) bool {
			return open.Scope != uuid.Nil && authorize(ctx, c.Request, open.Scope, open.CSRF) == nil
		}
		if err != nil || !authorized(lifetime) {
			_ = conn.Close(websocket.StatusPolicyViolation, "scope unavailable")
			return
		}
		ctx := conn.CloseRead(lifetime)
		channel := realtime.WalletChannel(open.Scope.String())
		sub := client.Subscribe(ctx, channel)
		defer func() { _ = sub.Close() }()
		changes := sub.ChannelWithSubscriptions()
		heartbeat := time.NewTicker(20 * time.Second)
		defer heartbeat.Stop()
		for {
			var frame struct {
				Type    string      `json:"type"`
				Version json.Number `json:"version,omitempty"`
			}
			select {
			case <-ctx.Done():
				return
			case <-heartbeat.C:
				frame.Type = "heartbeat"
			case message, ok := <-changes:
				if !ok {
					return
				}
				switch event := message.(type) {
				case *redis.Subscription:
					frame.Type = "ready"
				case *redis.Message:
					frame.Type = "wallet.changed"
					frame.Version = json.Number(event.Payload)
				default:
					continue
				}
			}
			deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
			if !authorized(deadline) {
				cancel()
				_ = conn.Close(websocket.StatusPolicyViolation, "scope unavailable")
				return
			}
			err = wsjson.Write(deadline, conn, frame)
			cancel()
			if err != nil {
				return
			}
		}
	})
}
