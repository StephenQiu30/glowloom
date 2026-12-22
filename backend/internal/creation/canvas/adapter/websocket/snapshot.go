package websocket

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/klauspost/compress/zstd"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const sceneSnapshotThreshold = 128 << 10

// One independent, size-declared frame per snapshot. No dictionary shared
// between users. EncodeAll is concurrency safe and bounds the encoder pool.
var snapshotWriter = sync.OnceValues(func() (*zstd.Encoder, error) {
	return zstd.NewWriter(nil, zstd.WithSingleSegment(true), zstd.WithEncoderCRC(false),
		zstd.WithEncoderLevel(zstd.SpeedBetterCompression), zstd.WithEncoderConcurrency(2))
})

func compressSceneSnapshot(raw []byte) []byte {
	if len(raw) < sceneSnapshotThreshold || len(raw) > 16<<20 {
		return raw
	}
	encoder, err := snapshotWriter()
	if err != nil {
		return raw
	}
	compressed := encoder.EncodeAll(raw, nil)
	if len(compressed) >= len(raw) {
		return raw
	}
	return compressed
}

func (p packet) largeSnapshot() bool {
	return p.Type == "yjs_snapshot" && p.YjsState != nil && len(p.YjsState.State) >= sceneSnapshotThreshold
}

// An opted-in client receives one atomic WebSocket message. Marshal never
// emits a literal newline in JSON strings, so the first LF separates the
// permissioned metadata from the unmodified Yjs bytes. Keep the original
// struct intact for other readers, the room and the durable journal.
func (p packet) encode(binarySnapshot bool) (websocket.MessageType, []byte, error) {
	if !binarySnapshot || !p.largeSnapshot() {
		data, err := json.Marshal(p)
		return websocket.MessageText, data, err
	}
	copyState := *p.YjsState
	raw := copyState.State
	copyState.State = nil
	p.YjsState = &copyState
	header, err := json.Marshal(p)
	if err != nil {
		return 0, nil, err
	}
	data := make([]byte, 0, len(header)+1+len(raw))
	data = append(data, header...)
	data = append(data, '\n')
	return websocket.MessageBinary, append(data, raw...), nil
}

// A cursor is only a hint about the in-memory projection in this browser.
// The authorized state read for this join owns the epoch, head and seat.
type sceneCursor struct {
	Epoch    uuid.UUID            `json:"epoch"`
	Seq      application.Revision `json:"commitSeq"`
	Revision application.Revision `json:"revision"`
	Hash     string               `json:"graphHash"`
}

func (h *Handler) resumeScene(ctx context.Context, actor identity.Principal, state application.YjsState, cursor *sceneCursor, positions bool) (*yjsDeltaBatch, error) {
	if cursor == nil || cursor.Epoch != state.Epoch || cursor.Seq > state.CommitSeq || cursor.Revision > state.Document.Revision || cursor.Hash == "" {
		return nil, nil
	}
	batch := &yjsDeltaBatch{Epoch: state.Epoch, FromSeq: cursor.Seq, Updates: []application.YjsDelta{}}
	if cursor.Seq == state.CommitSeq {
		if cursor.Revision != state.Document.Revision || cursor.Hash != state.GraphHash {
			return nil, nil
		}
		return batch, nil
	}
	head := application.YjsHead{Epoch: state.Epoch, CommitSeq: state.CommitSeq, Revision: state.Document.Revision, Writable: state.Document.Permissions.Write}
	updates, err := h.yjs.Deltas(ctx, actor, state.DocumentID, application.YjsDeltaRange{
		Epoch: state.Epoch, BaseHash: cursor.Hash, FromSeq: cursor.Seq, FromRevision: cursor.Revision, Head: head, Positions: positions,
	})
	if err != nil || len(updates) == 0 {
		return nil, err
	}
	last := updates[len(updates)-1]
	if last.CommitSeq != state.CommitSeq || last.Document.Revision != head.Revision || last.GraphHash != state.GraphHash {
		return nil, nil
	}
	for i := range updates {
		p := &updates[i].Document.Permissions
		p.Write = p.Write && head.Writable
	}
	batch.Updates = updates
	return batch, nil
}
