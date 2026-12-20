package application

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// PositionAnchor identifies the immutable full version behind a bounded run of
// incremental edits. Its owner is an existing collab_version in the same epoch.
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
	CheckGuard   bool           `json:"checkGuard,omitempty"`
	replay       positionReplay
}

// Checkpoint bounds replay without requiring a full candidate evaluation.
// The runtime returns the cumulative Yjs delta only at this boundary.
func (b PositionBase) Checkpoint() bool {
	return (b.CommitSeq-b.Anchor.CommitSeq+1)%MaxPositionTail == 0
}

// TextEdit carries only the changed field group of an independent text node.
// The server supplies the existing document, content and input versions.
type TextEdit struct {
	ID     uuid.UUID          `json:"id"`
	Kind   string             `json:"kind"`
	Config domain.NodeConfig  `json:"config"`
	Groups *YjsConflictGroups `json:"groups"`
}

// PositionCandidate binds one observed Yjs mutation to the retained head.
type PositionCandidate struct {
	Missing      bool                    `json:"missing"`
	Folded       []byte                  `json:"folded"`
	FoldedHash   string                  `json:"foldedHash"`
	NextID       uuid.UUID               `json:"nextId"`
	UpdateID     uuid.UUID               `json:"updateId"`
	PayloadHash  string                  `json:"payloadHash"`
	GraphHash    string                  `json:"graphHash"`
	Moves        []domain.PositionChange `json:"moves"`
	Sizes        []domain.SizeChange     `json:"sizes,omitempty"`
	GuardTargets []uuid.UUID             `json:"guardTargets,omitempty"`
	Text         *TextEdit               `json:"text,omitempty"`
}

// ValidLayoutBatch must match one runtime transaction, never a mixture.
func (c PositionCandidate) ValidLayoutBatch() bool {
	if len(c.GuardTargets) != 0 || c.Text != nil || c.Missing {
		return false
	}
	return len(c.Sizes) == 0 && len(c.Moves) > 0 && len(c.Moves) <= domain.MaxPositionChanges ||
		len(c.Moves) == 0 && len(c.Sizes) > 0 && len(c.Sizes) <= domain.MaxMediaSizeChanges
}

// Plain XmlText is merged by Yjs. A draft replaces a map value, possibly
// initializing the manual parameter group and media sizing policy.
func (t TextEdit) validGroups() bool {
	if t.Groups == nil || t.ID == uuid.Nil {
		return false
	}
	reads, writes := t.Groups.Reads, t.Groups.Writes
	if t.Kind == "body" {
		return len(reads)+len(writes) == 0
	}
	p := "node/" + t.ID.String() + "/"
	if t.Kind != "draft" || !slices.Contains(reads, p+"life") || !slices.Contains(writes, p+"native") ||
		slices.Contains(reads, p+"geometry") != slices.Contains(writes, p+"media") {
		return false
	}
	for _, key := range reads {
		if key != p+"life" && key != p+"geometry" {
			return false
		}
	}
	for _, key := range writes {
		if key != p+"native" && key != p+"parameters" && key != p+"media" {
			return false
		}
	}
	return len(reads) <= 2 && len(writes) <= 3
}

// ValidFor checks whether an edit can use this incremental baseline.
// Text edits with a stale guard need the normal merge and conflict checks.
func (c PositionCandidate) ValidFor(b PositionBase, u YjsUpdate) bool {
	if c.Text == nil {
		return c.ValidLayoutBatch()
	}
	t := c.Text
	return !b.CheckGuard && u.RequireGuard && u.Guard != nil && u.Guard.BaseSeq == b.CommitSeq &&
		!u.StoryboardCommand && u.ReviewSeq == nil && t.validGroups() &&
		!c.Missing && len(c.GuardTargets)+len(c.Moves)+len(c.Sizes) == 0 &&
		!t.Config.IsOpaque()
}

// ChecksOnly verifies a read-only observation of existing Yjs origins. The
// store may persist a rejection for it, but must never advance the document.
func (c PositionCandidate) ChecksOnly(b PositionBase, u YjsUpdate) bool {
	return b.CheckGuard && c.Text == nil && u.Guard != nil && u.Guard.BaseSeq < b.CommitSeq &&
		len(c.GuardTargets) > 0 && len(c.GuardTargets) <= domain.MaxMediaSizeChanges &&
		len(c.Moves) == 0 && len(c.Sizes) == 0 && len(c.Folded) == 0 && !c.Missing &&
		c.UpdateID == u.UpdateID && c.PayloadHash == u.PayloadHash && c.GraphHash == b.GraphHash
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

// The full checkpoint stays fixed. Count actual accepted bytes since that
// checkpoint, replacing the tail with its cumulative delta at each fold.
// An exhausted budget hands the original request to full admission.
type positionReplay struct {
	used, limit int
	growth      int
	nodes       int
}

// NodeCount is constant during a run of layout and single-node field edits.
func (b PositionBase) NodeCount() int { return b.replay.nodes }

// Charge the entire new group even on replacement. Never refund projection
// growth when binary clocks fold. A full snapshot measures both budgets anew.
func (r *positionReplay) charge(t *TextEdit) bool {
	if t == nil {
		return true
	}
	body, err := json.Marshal(t.Config)
	if err != nil || len(body) > 32<<10 {
		return false
	}
	cost := len(body) + 256 // counters, optional keys and separators
	if r.growth+cost > 384<<10 {
		return false
	}
	r.growth += cost
	r.limit -= cost
	return true
}

func (r positionReplay) fits(delta int) bool {
	return delta > 0 && delta <= MaxPositionBytes && r.used <= r.limit-delta
}

func positionBudget(state YjsState) (positionReplay, bool) {
	// Reserve space for Yjs re-encoding, both coordinates of every node to
	// grow to their longest JSON representation, and revision counters.
	const binaryReserve = 512 << 10
	projectionReserve := domain.MaxNodes*2*24 + 1024
	const snapshotBudget = 15 << 20 // runtime requireSnapshotCapacity
	if state.CheckpointID == uuid.Nil || state.Document.ReadOnlyReason != nil ||
		len(state.State) == 0 || len(state.State) > domain.MaxDocumentBytes-binaryReserve-MaxPositionBytes || len(state.PositionTail) > MaxPositionTail ||
		state.CommandDocument.ID != state.DocumentID || state.CommandDocument.SchemaVersion != SchemaVersion || !domain.ValidLayout(state.CommandDocument) {
		return positionReplay{}, false
	}
	// A smaller media rectangle can use more JSON digits. Its eligibility
	// cannot change within this chain (no content, parent or binding edits).
	for _, n := range state.CommandDocument.Nodes {
		if domain.FixedMedia(n) {
			projectionReserve += 2 * 24
		}
	}
	maxBinary := domain.MaxDocumentBytes
	for _, v := range []any{state.Document, state.CommandDocument} {
		body, err := json.Marshal(v)
		if err != nil || len(body) > 6<<20 {
			return positionReplay{}, false
		}
		// Base64 uses four bytes per three complete or partial binary bytes.
		maxBinary = min(maxBinary, (snapshotBudget-len(body)-projectionReserve)/4*3)
	}
	budget := positionReplay{limit: maxBinary - len(state.State) - binaryReserve, nodes: len(state.CommandDocument.Nodes)}
	for _, patch := range state.PositionTail {
		budget.used += len(patch)
	}
	// A fold replaces the tail. Charge its actual size at that boundary,
	// rather than reserving a second worst-case fold for every small move.
	return budget, budget.limit >= MaxPositionBytes && budget.used <= budget.limit
}

// CommittedLayout starts a new bounded tail after a content edit. Budget
// checks use the actual persisted document, outside the database lock.
func CommittedLayout(doc domain.Document, candidate *YjsCandidate, result YjsReceipt) *PositionBase {
	if candidate == nil || candidate.PositionCheckpointID == nil || len(doc.Nodes) == 0 ||
		candidate.DocumentID != doc.ID || result.Status != YjsReceiptStatusAccepted ||
		result.Epoch != candidate.Epoch || result.CommitSeq != candidate.CommitSeq+1 ||
		result.ContentRevision != Revision(doc.Revision) || result.GraphHash != candidate.GraphHash {
		return nil
	}
	b := PositionBase{YjsBinding: candidate.YjsBinding, Revision: result.ContentRevision, CheckpointID: *candidate.PositionCheckpointID, GraphHash: result.GraphHash}
	b.CommitSeq = result.CommitSeq
	b.Anchor = PositionAnchor{CheckpointID: b.CheckpointID, CommitSeq: b.CommitSeq, Revision: b.Revision}
	budget, ok := positionBudget(YjsState{
		YjsBinding: b.YjsBinding, CheckpointID: b.CheckpointID, State: candidate.State, CommandDocument: doc, Document: Snapshot(doc),
	})
	if !ok {
		return nil
	}
	b.replay = budget
	return &b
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
	if len(tail) == 0 && (!warm || !canCommit || state.CheckpointID == uuid.Nil ||
		s.positions.get(state.DocumentID).CheckpointID == state.CheckpointID) {
		return state, nil
	}
	var budget positionReplay
	// Even a small graph can contain many media references. Moving one
	// card must not incur the general projection's full reference lookup.
	// Empty boards have no placement to cache yet.
	if warm && canCommit && len(state.CommandDocument.Nodes) > 0 {
		budget, warm = positionBudget(state)
	} else {
		warm = false
	}
	if len(tail) == 0 && !warm {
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
		b.replay = budget
		s.positions.put(b)
	}
	return state, nil
}

// A V1 ContentAny value contains "position" or both size keys. This negative
// filter only avoids priming an index for unrelated edits. Every positive
// match must still be decoded and validated by the Yjs runtime.
func smallGuardedEdit(update YjsUpdate) bool {
	return update.RequireGuard && update.Guard != nil && update.ReviewSeq == nil &&
		!update.StoryboardCommand && len(update.Update) <= MaxPositionBytes
}

func mayMove(update YjsUpdate) bool {
	return smallGuardedEdit(update) && (bytes.Contains(update.Update, []byte("position")) ||
		bytes.Contains(update.Update, []byte("width")) && bytes.Contains(update.Update, []byte("height")))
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
	if b.Epoch != update.Epoch || b.CommitSeq < update.Guard.BaseSeq || !b.replay.fits(len(update.Update)) {
		return YjsReceipt{}, false, nil
	}
	// A fit may have committed between pointer down and release. Resolve the
	// affected fields before consuming a warm index on an older guard. A
	// confirmed conflict leaves that exact head ready for the next gesture.
	b.CheckGuard = update.Guard.BaseSeq < b.CommitSeq
	candidate, err := runtime.PreparePositions(ctx, b, update)
	if err != nil {
		return YjsReceipt{}, false, err
	}
	if len(candidate.GuardTargets) != 0 {
		if !candidate.ChecksOnly(b, update) {
			return YjsReceipt{}, false, fmt.Errorf("invalid position guard observation")
		}
		checked, e := commitAdmission(ctx, a, id)
		if e != nil {
			return YjsReceipt{}, false, e
		}
		receipt, _, e := store.CommitPositions(checked, a, b, update, candidate)
		if errors.Is(e, ErrYjsContention) {
			s.positions.forget(b)
			return YjsReceipt{}, false, nil
		}
		if e != nil || receipt.Status != "" {
			return receipt, true, e
		}
		// No conflict was found. Integrate the update and repeat all
		// checks against the locked head before any write is accepted.
		b.CheckGuard = false
		candidate, err = runtime.PreparePositions(ctx, b, update)
		if err != nil {
			return YjsReceipt{}, false, err
		}
	}
	b.CheckGuard = false
	if candidate.Missing {
		s.positions.forget(b)
	}
	if !candidate.ValidFor(b, update) {
		return YjsReceipt{}, false, nil
	}
	if !b.replay.charge(candidate.Text) || !b.replay.fits(len(update.Update)) {
		s.positions.forget(b)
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
	if len(candidate.Folded) > b.replay.limit {
		// Preparing the fold consumed this generation. Let full admission
		// verify the resulting document before anything is committed.
		s.positions.forget(b)
		return YjsReceipt{}, false, nil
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
		if b.Checkpoint() {
			b.replay.used = len(candidate.Folded)
		} else {
			b.replay.used += len(update.Update)
		}
		b.CheckpointID = candidate.NextID
		b.GraphHash = receipt.GraphHash
		b.Revision = receipt.ContentRevision
		b.CommitSeq = receipt.CommitSeq
		s.positions.put(b)
	}
	return receipt, true, err
}
