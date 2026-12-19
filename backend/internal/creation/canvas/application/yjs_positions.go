package application

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// PositionAnchor identifies the immutable full version behind a bounded run of
// translations. Its owner is an existing collab_version in the same epoch.
type PositionAnchor struct {
	CheckpointID uuid.UUID `json:"checkpointId"`
	CommitSeq    Revision  `json:"commitSeq"`
	Revision     Revision  `json:"revision"`
}

// Limits on replay depth, one move and its cumulative checkpoint.
const (
	MaxPositionTail        = 128
	MaxPositionBytes       = 8192
	MaxFoldedPositionBytes = 512 << 10
)

// PositionBase contains no graph, credentials or authorization. All authority
// and the exact head identity are checked again by the committing transaction.
type PositionBase struct {
	YjsBinding
	CheckpointID uuid.UUID      `json:"checkpointId"`
	GraphHash    string         `json:"graphHash"`
	Revision     Revision       `json:"-"`
	Anchor       PositionAnchor `json:"-"`
}

// Checkpoint bounds replay without requiring a full candidate evaluation.
// The runtime returns the cumulative Yjs delta only at this boundary.
func (b PositionBase) Checkpoint() bool {
	return (b.CommitSeq-b.Anchor.CommitSeq+1)%MaxPositionTail == 0
}

// PositionCandidate binds the runtime-observed placement replacements to one request.
type PositionCandidate struct {
	Missing     bool                    `json:"missing"`
	Folded      []byte                  `json:"folded"`
	FoldedHash  string                  `json:"foldedHash"`
	NextID      uuid.UUID               `json:"nextId"`
	UpdateID    uuid.UUID               `json:"updateId"`
	PayloadHash string                  `json:"payloadHash"`
	GraphHash   string                  `json:"graphHash"`
	Moves       []domain.PositionChange `json:"moves"`
}

type positionRuntime interface {
	RetainPositions(context.Context, PositionBase) (bool, error)
	Materialize(context.Context, PositionBase, []byte, [][]byte, bool) ([]byte, bool, error)
	PreparePositions(context.Context, PositionBase, YjsUpdate) (PositionCandidate, error)
}
type positionStore interface {
	CommitPositions(context.Context, identity.Principal, PositionBase, YjsUpdate, PositionCandidate) (YjsReceipt, bool, error)
}

type livePositionHead struct {
	PositionBase
	renewed time.Time
}

type positionHeads struct {
	mu      sync.Mutex
	heads   map[uuid.UUID]livePositionHead
	writers map[uuid.UUID]chan struct{}
}

// The runtime consumes the index while preparing a successor. A second
// editor of this document waits for the committed head, not a speculative
// candidate. Never hold the registry lock across I/O or another canvas.
func (c *positionHeads) acquire(ctx context.Context, id uuid.UUID) (func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		c.mu.Lock()
		if active := c.writers[id]; active != nil {
			c.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-active:
				continue
			}
		}
		if c.writers == nil {
			c.writers = make(map[uuid.UUID]chan struct{})
		}
		done := make(chan struct{})
		c.writers[id] = done
		c.mu.Unlock()
		return func() {
			c.mu.Lock()
			delete(c.writers, id)
			close(done)
			c.mu.Unlock()
		}, nil
	}
}

func (c *positionHeads) get(id uuid.UUID) PositionBase {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.heads[id].PositionBase
}
func (c *positionHeads) forget(b PositionBase) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.heads[b.DocumentID].CheckpointID == b.CheckpointID {
		delete(c.heads, b.DocumentID)
	}
}

func (c *positionHeads) put(b PositionBase) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.heads == nil {
		c.heads = make(map[uuid.UUID]livePositionHead)
	}
	if old, ok := c.heads[b.DocumentID]; ok {
		if old.Epoch == b.Epoch && old.CommitSeq > b.CommitSeq {
			return
		}
	} else if len(c.heads) >= 32 {
		for id := range c.heads {
			delete(c.heads, id)
			break
		}
	}
	c.heads[b.DocumentID] = livePositionHead{b, time.Now()}
}

// RetainPositions piggybacks on a successful writable heartbeat. Coalesce
// all editors of the exact same head. A miss must never cause a background
// graph read or interrupt the heartbeat, even when the runtime is busy.
func (s *YjsService) RetainPositions(ctx context.Context, id uuid.UUID, head YjsHead) {
	runtime, ok := s.runtime.(positionRuntime)
	if !ok || !head.Writable {
		return
	}
	c := &s.positions
	c.mu.Lock()
	b, ok := c.heads[id]
	if !ok || b.Epoch != head.Epoch || b.CommitSeq != head.CommitSeq || b.Revision != head.Revision || time.Since(b.renewed) < 80*time.Second {
		c.mu.Unlock()
		return
	}
	b.renewed = time.Now()
	c.heads[id] = b
	c.mu.Unlock()
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if ready, err := runtime.RetainPositions(short, b.PositionBase); err == nil && !ready {
		c.forget(b.PositionBase)
	}
}

// Reserve room for a complete tail before taking the first shortcut. Each
// append has at most 32 bounded pairs and 8 KiB of binary data. Larger or
// nearly full documents continue through exact capacity checks.
func positionEligible(state YjsState) bool {
	if state.CheckpointID == uuid.Nil || state.Document.ReadOnlyReason != nil ||
		len(state.State) < 128<<10 || len(state.State) > 4<<20 || len(state.PositionTail) > MaxPositionTail ||
		state.CommandDocument.ID != state.DocumentID || state.CommandDocument.SchemaVersion != SchemaVersion || !domain.ValidLayout(state.CommandDocument) {
		return false
	}
	for _, v := range []any{state.Document, state.CommandDocument} {
		body, err := json.Marshal(v)
		if err != nil || len(body) > 6<<20 {
			return false
		}
	}
	return true
}

// prepareSnapshot is the only boundary where a durable checkpoint plus its
// ordered tail becomes a public Yjs snapshot. Never serve a stale prefix.
func (s *YjsService) prepareSnapshot(ctx context.Context, state YjsState, warm bool) (YjsState, error) {
	runtime, ok := s.runtime.(positionRuntime)
	_, canCommit := s.store.(positionStore)
	tail := state.PositionTail
	if !ok {
		if len(tail) != 0 {
			return YjsState{}, fmt.Errorf("position checkpoint runtime unavailable")
		}
		return state, nil
	}
	warm = warm && canCommit && positionEligible(state)
	if len(tail) == 0 && (!warm || s.positions.get(state.DocumentID).CheckpointID == state.CheckpointID) {
		return state, nil
	}
	b := PositionBase{YjsBinding: state.YjsBinding, Revision: state.Document.Revision, CheckpointID: state.CheckpointID, GraphHash: state.GraphHash, Anchor: state.PositionAnchor}
	if len(tail) == 0 {
		b.Anchor = PositionAnchor{CheckpointID: b.CheckpointID, CommitSeq: b.CommitSeq, Revision: b.Revision}
		tail = [][]byte{}
	}
	full, ready, err := runtime.Materialize(ctx, b, state.State, tail, warm)
	if len(tail) > 0 {
		if err != nil {
			return YjsState{}, err
		}
		if len(full) == 0 || len(full) > domain.MaxDocumentBytes {
			return YjsState{}, fmt.Errorf("invalid materialized checkpoint")
		}
		state.State = full
		state.PositionTail = nil
	}
	if warm && ready && err == nil {
		s.positions.put(b)
	}
	return state, nil
}

// A V1 ContentAny placement contains its "position" key. This negative
// filter only avoids priming an index for unrelated edits. Every positive
// match must still be decoded and validated by the Yjs runtime.
func mayMove(update YjsUpdate) bool {
	return update.RequireGuard && update.Guard != nil && update.ReviewSeq == nil &&
		!update.StoryboardCommand && len(update.Update) <= MaxPositionBytes &&
		bytes.Contains(update.Update, []byte("position"))
}

// tryPositions never trusts client-supplied node IDs or coordinates. The
// runtime derives them from the integrated Yjs transaction. Misses and mixed
// edits keep exactly the same request identity for general admission.
func (s *YjsService) tryPositions(ctx context.Context, a identity.Principal, id uuid.UUID, update YjsUpdate) (YjsReceipt, bool, error) {
	runtime, ok := s.runtime.(positionRuntime)
	store, canCommit := s.store.(positionStore)
	if !ok || !canCommit {
		return YjsReceipt{}, false, nil
	}
	release, err := s.positions.acquire(ctx, id)
	if err != nil {
		return YjsReceipt{}, false, err
	}
	defer release()
	b := s.positions.get(id)
	if b.Epoch != update.Epoch || b.CommitSeq < update.Guard.BaseSeq {
		return YjsReceipt{}, false, nil
	}
	candidate, err := runtime.PreparePositions(ctx, b, update)
	if err != nil {
		return YjsReceipt{}, false, err
	}
	if candidate.Missing {
		s.positions.forget(b)
	}
	if len(candidate.Moves) == 0 {
		return YjsReceipt{}, false, nil
	}
	if b.Checkpoint() != (len(candidate.Folded) > 0) || len(candidate.Folded) > MaxFoldedPositionBytes {
		return YjsReceipt{}, false, fmt.Errorf("invalid position checkpoint size")
	}
	if b.Checkpoint() {
		h := sha256.Sum256(candidate.Folded)
		if hex.EncodeToString(h[:]) != candidate.FoldedHash {
			return YjsReceipt{}, false, fmt.Errorf("invalid position checkpoint digest")
		}
	}
	if candidate.NextID == uuid.Nil || candidate.NextID == b.CheckpointID ||
		candidate.UpdateID != update.UpdateID || candidate.PayloadHash != update.PayloadHash ||
		len(candidate.GraphHash) != 64 {
		return YjsReceipt{}, false, fmt.Errorf("invalid placement candidate binding")
	}
	commitCtx, err := commitAdmission(ctx, a, id)
	if err != nil {
		return YjsReceipt{}, false, err
	}
	receipt, installed, err := store.CommitPositions(commitCtx, a, b, update, candidate)
	// The runtime has consumed this index. Retire only this generation if
	// the transaction lost a race, rolled back or was rejected.
	if err != nil || !installed {
		s.positions.forget(b)
	}
	if errors.Is(err, ErrYjsContention) {
		return YjsReceipt{}, false, nil
	}
	if err == nil && installed && receipt.Status == YjsReceiptStatusAccepted && receipt.CommitSeq == b.CommitSeq+1 && receipt.GraphHash == candidate.GraphHash {
		b.CheckpointID = candidate.NextID
		b.GraphHash = receipt.GraphHash
		b.Revision = receipt.ContentRevision
		b.CommitSeq = receipt.CommitSeq
		s.positions.put(b)
	}
	return receipt, true, err
}
