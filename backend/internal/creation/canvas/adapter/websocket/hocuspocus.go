package websocket

import (
	"context"
	"sync"
	"time"

	"github.com/coder/websocket"

	canvaspb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
)

// HocuspocusRuntime opens a private provider stream for a single route.
type HocuspocusRuntime interface {
	Hocuspocus(context.Context, string) (canvaspb.CanvasRuntime_HocuspocusClient, error)
}

// WithHocuspocus enables the SDK transport on the live gateway.
func (h *Handler) WithHocuspocus(runtime HocuspocusRuntime) *Handler { h.transport = runtime; return h }

type readFrame func(context.Context) (websocket.MessageType, []byte, error)
type writeFrame func(context.Context, websocket.MessageType, []byte) error

// Only the private runtime may decode browser frames into gateway commands.
// Serialize both producers because gRPC permits one concurrent sender.
func bridge(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn, stream canvaspb.CanvasRuntime_HocuspocusClient) (readFrame, writeFrame, func()) {
	var mu sync.Mutex
	var closing bool
	go func() {
		defer cancel()
		for {
			kind, wire, err := conn.Read(ctx)
			if err != nil || kind != websocket.MessageBinary || len(wire) == 0 {
				return
			}
			mu.Lock()
			if closing {
				mu.Unlock()
				return
			}
			err = stream.Send(&canvaspb.CollaborationFrame{Wire: wire})
			mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	read := func(ctx context.Context) (websocket.MessageType, []byte, error) {
		for {
			frame, err := stream.Recv()
			if err != nil {
				return 0, nil, err
			}
			if len(frame.Wire) == 0 {
				return websocket.MessageText, []byte(frame.Payload), nil
			}
			writeCtx, stop := context.WithTimeout(ctx, sceneDownloadTimeout)
			err = conn.Write(writeCtx, websocket.MessageBinary, frame.Wire)
			stop()
			if err != nil {
				return 0, nil, err
			}
		}
	}
	write := func(ctx context.Context, _ websocket.MessageType, body []byte) error {
		stop := context.AfterFunc(ctx, cancel)
		defer stop()
		mu.Lock()
		defer mu.Unlock()
		if closing {
			return context.Canceled
		}
		return stream.Send(&canvaspb.CollaborationFrame{Payload: string(body)})
	}
	drain := func() {
		// Deliver the final denial/receipt before the public socket is closed.
		timer := time.AfterFunc(2*time.Second, cancel)
		defer timer.Stop()
		mu.Lock()
		closing = true
		_ = stream.CloseSend()
		mu.Unlock()
		<-ctx.Done()
	}
	return read, write, drain
}
