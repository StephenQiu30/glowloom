package websocket

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const sceneSnapshotThreshold = 128 << 10

func (p packet) largeSnapshot() bool {
	return p.Type == "yjs_snapshot" && p.YjsState != nil && len(p.YjsState.State) >= sceneSnapshotThreshold
}

// A cursor is only a hint about the in-memory projection in this browser.
// The authorized state read for this join owns the epoch, head and seat.
type sceneCursor struct {
	Epoch    uuid.UUID            `json:"epoch"`
	Seq      application.Revision `json:"commitSeq"`
	Revision application.Revision `json:"revision"`
	Hash     string               `json:"graphHash"`
}

func (h *Handler) resumeScene(ctx context.Context, actor identity.Principal, state application.YjsState, cursor *sceneCursor) (*yjsDeltaBatch, error) {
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
		Epoch: state.Epoch, BaseHash: cursor.Hash, FromSeq: cursor.Seq, FromRevision: cursor.Revision, Head: head,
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
