package canvas_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// TestYjsWebSocketSnapshotPerformance exercises the authenticated production
// handler against the same text-node workload as TestYjsSyncPerformance.
func TestYjsWebSocketSnapshotPerformance(t *testing.T) {
	if os.Getenv("GLOWLOOM_CANVAS_PERF") != "1" {
		t.Skip("set GLOWLOOM_CANVAS_PERF=1 with a dedicated isolated PostgreSQL DSN")
	}
	const count = 12
	incremental := os.Getenv("GLOWLOOM_CANVAS_WS_DELTA") == "1"
	query, editPacket := "", "yjs_snapshot"
	if incremental {
		query, editPacket = "?yjs_delta=1", "yjs_delta"
	}
	for _, size := range []int{50, 200, 2000} {
		for repeat := range 3 {
			t.Run(fmt.Sprintf("%d/%d", size, repeat), func(t *testing.T) {
				f := newLiveFixture(t)
				store := canvasStore(f.db)
				nodeID := seedPerformanceNodes(t, f.db, store, f.actor, f.doc.ID, size)
				service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
				initial, err := service.Initialize(t.Context(), f.actor, f.doc.ID, canvas.Revision(1+(size+99)/100))
				if err != nil {
					t.Fatal(err)
				}
				updates := generatePerformanceUpdates(t, initial, nodeID, "drag", count)
				var sockets [3]*websocket.Conn
				var clients [3]uuid.UUID
				for i := range sockets {
					sockets[i] = f.dialQuery(t, query)
					sockets[i].SetReadLimit(16 << 20)
					clients[i] = uuid.New()
					liveSend(t, sockets[i], map[string]any{"type": "join", "protocol_version": 5, "client_id": clients[i], "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
					snapshot := readYjsUntil(t, sockets[i], func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
					if snapshot.State.Epoch != initial.Epoch || len(snapshot.State.Document.Nodes) != size {
						t.Fatal("unexpected initial canvas in the socket")
					}
				}

				loads := make([]float64, 0, count)
				syncs := make([]snapshotSample, 0, count)
				for range count {
					started := time.Now()
					state, err := service.Load(t.Context(), f.actor, f.doc.ID)
					loads = append(loads, durationMS(time.Since(started)))
					if err != nil || state.CommitSeq != initial.CommitSeq || state.Epoch != initial.Epoch {
						t.Fatalf("load authoritative baseline: %v", err)
					}

					started = time.Now()
					liveSend(t, sockets[0], map[string]any{"type": "sync"})
					ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
					sample, err := readPerformanceSnapshot(ctx, sockets[0], initial.Epoch, initial.CommitSeq, started)
					cancel()
					if err != nil {
						t.Fatal(err)
					}
					syncs = append(syncs, sample)
				}

				edits := make([]snapshotFanoutSample, 0, count)
				for i, update := range updates {
					update.Epoch, update.SessionID, update.UpdateID = initial.Epoch, clients[0], uuid.New()
					edits = append(edits, measureSnapshotFanout(t, sockets, update, initial.CommitSeq+canvas.Revision(i+1), editPacket))
				}
				encoded, err := json.Marshal(map[string]any{"nodes": size, "incremental": incremental, "repeat": repeat, "load_ms": loads, "sync": syncs, "drag": edits})
				if err != nil {
					t.Fatal(err)
				}
				t.Logf("CANVAS_WS_PERF %s", encoded)
			})
		}
	}
}

type snapshotSample struct {
	Milliseconds     float64 `json:"ms"`
	PayloadBytes     int     `json:"payload_bytes"`
	Base64StateBytes int     `json:"base64_state_bytes"`
	ProjectionBytes  int     `json:"projection_bytes"`
}

type snapshotFanoutSample struct {
	DeltaBytes int               `json:"delta_bytes"`
	AckMS      float64           `json:"ack_ms"`
	Snapshots  [3]snapshotSample `json:"snapshots"`
}

type performancePacket struct {
	Delta *struct {
		Epoch   uuid.UUID       `json:"epoch"`
		FromSeq canvas.Revision `json:"fromSeq"`
		Updates []struct {
			CommitSeq canvas.Revision `json:"commitSeq"`
			Update    json.RawMessage `json:"update"`
			Document  json.RawMessage `json:"document"`
		} `json:"updates"`
	} `json:"yjs_delta"`
	Type    string             `json:"type"`
	OpID    uuid.UUID          `json:"op_id"`
	Code    string             `json:"code"`
	Status  int                `json:"status"`
	Receipt *canvas.YjsReceipt `json:"yjs_receipt"`
	State   *struct {
		Epoch      uuid.UUID       `json:"epoch"`
		CommitSeq  canvas.Revision `json:"commitSeq"`
		State      json.RawMessage `json:"state"`
		Projection json.RawMessage `json:"document"`
	} `json:"yjs_state"`
}

func readPerformancePacket(ctx context.Context, conn *websocket.Conn, kind string) (performancePacket, time.Time, int, error) {
	for {
		_, body, err := conn.Read(ctx)
		received := time.Now()
		if err != nil {
			return performancePacket{}, time.Time{}, 0, err
		}
		var packet performancePacket
		if err := json.Unmarshal(body, &packet); err != nil {
			return performancePacket{}, time.Time{}, 0, err
		}
		if packet.Type == "error" {
			return performancePacket{}, time.Time{}, 0, fmt.Errorf("canvas WebSocket status %d: %s", packet.Status, packet.Code)
		}
		if kind == "yjs_delta" && (packet.Type == "yjs_snapshot" || packet.Type == "yjs_ack") {
			return performancePacket{}, time.Time{}, 0, fmt.Errorf("received %s before expected delta", packet.Type)
		}
		if packet.Type == kind {
			return packet, received, len(body), nil
		}
	}
}

func readPerformanceSnapshot(ctx context.Context, conn *websocket.Conn, epoch uuid.UUID, seq canvas.Revision, started time.Time) (snapshotSample, error) {
	return readPerformanceState(ctx, conn, epoch, seq, started, "yjs_snapshot")
}

func readPerformanceState(ctx context.Context, conn *websocket.Conn, epoch uuid.UUID, seq canvas.Revision, started time.Time, kind string) (snapshotSample, error) {
	packet, received, size, err := readPerformancePacket(ctx, conn, kind)
	if err != nil {
		return snapshotSample{}, err
	}
	if kind == "yjs_delta" {
		if packet.Delta == nil || packet.Delta.Epoch != epoch || packet.Delta.FromSeq != seq-1 ||
			len(packet.Delta.Updates) != 1 || packet.Delta.Updates[0].CommitSeq != seq {
			return snapshotSample{}, fmt.Errorf("unexpected incremental sequence %d", seq)
		}
		update := packet.Delta.Updates[0]
		return snapshotSample{Milliseconds: durationMS(received.Sub(started)), PayloadBytes: size,
			Base64StateBytes: len(update.Update) - 2, ProjectionBytes: len(update.Document)}, nil
	}
	if packet.State == nil || packet.State.Epoch != epoch || packet.State.CommitSeq != seq || len(packet.State.State) <= 2 {
		return snapshotSample{}, fmt.Errorf("unexpected snapshot identity for sequence %d", seq)
	}
	return snapshotSample{
		Milliseconds:     durationMS(received.Sub(started)),
		PayloadBytes:     size,
		Base64StateBytes: len(packet.State.State) - 2, // Exclude JSON quotes.
		ProjectionBytes:  len(packet.State.Projection),
	}, nil
}

func measureSnapshotFanout(t *testing.T, sockets [3]*websocket.Conn, update canvas.YjsUpdate, seq canvas.Revision, kind string) snapshotFanoutSample {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	type result struct {
		index  int
		sample snapshotSample
		err    error
	}
	peers := make(chan result, len(sockets)-1)
	started := time.Now()
	for i := 1; i < len(sockets); i++ {
		go func() {
			sample, err := readPerformanceState(ctx, sockets[i], update.Epoch, seq, started, kind)
			peers <- result{index: i, sample: sample, err: err}
		}()
	}
	update.Guard = &canvas.YjsWriteGuard{BaseSeq: seq - 1}
	liveSend(t, sockets[0], map[string]any{"type": "yjs_submit", "op_id": update.UpdateID, "body": update})
	sample := snapshotFanoutSample{DeltaBytes: len(update.Update)}
	origin, err := readPerformanceState(ctx, sockets[0], update.Epoch, seq, started, kind)
	if err != nil {
		t.Fatal(err)
	}
	sample.Snapshots[0] = origin
	ack, received, _, err := readPerformancePacket(ctx, sockets[0], "yjs_ack")
	if err != nil || ack.Receipt == nil || ack.Receipt.Status != canvas.YjsReceiptStatusAccepted || ack.OpID != update.UpdateID || ack.Receipt.PayloadHash != update.PayloadHash || ack.Receipt.CommitSeq != seq {
		t.Fatalf("unexpected acceptance for sequence %d: %v", seq, err)
	}
	sample.AckMS = durationMS(received.Sub(started))
	for range len(sockets) - 1 {
		peer := <-peers
		if peer.err != nil {
			t.Fatal(peer.err)
		}
		sample.Snapshots[peer.index] = peer.sample
	}
	return sample
}

func durationMS(d time.Duration) float64 {
	return float64(d) / float64(time.Millisecond)
}
