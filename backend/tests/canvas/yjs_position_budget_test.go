package canvas_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestPositionCandidateRequiresOneBoundedLayoutField(t *testing.T) {
	for _, tc := range []struct {
		moves, sizes int
		ok           bool
	}{
		{0, 0, false}, {1, 1, false}, {32, 0, true}, {33, 0, false}, {0, 100, true}, {0, 101, false},
	} {
		c := canvas.PositionCandidate{Moves: make([]domain.PositionChange, tc.moves), Sizes: make([]domain.SizeChange, tc.sizes)}
		if c.ValidLayoutBatch() != tc.ok {
			t.Fatalf("moves=%d sizes=%d", tc.moves, tc.sizes)
		}
	}
}

func TestContentCheckpointRequiresExactCommitAndSpaceForLayout(t *testing.T) {
	id, checkpoint, epoch := uuid.New(), uuid.New(), uuid.New()
	w, h := 320., 180.
	doc := domain.Document{ID: id, Revision: 9, SchemaVersion: canvas.SchemaVersion,
		Nodes: []domain.Node{{ID: uuid.New(), Title: "标题", NodeType: "text", Width: &w, Height: &h}}}
	candidate := &canvas.YjsCandidate{PositionCheckpointID: &checkpoint, YjsBinding: canvas.YjsBinding{DocumentID: id, Epoch: epoch, CommitSeq: 7}, State: []byte{1}, GraphHash: strings.Repeat("a", 64)}
	result := canvas.YjsReceipt{Status: canvas.YjsReceiptStatusAccepted, Epoch: epoch, CommitSeq: 8, ContentRevision: 9, GraphHash: candidate.GraphHash}
	head := canvas.CommittedLayout(doc, candidate, result)
	if head == nil || head.CommitSeq != 8 || head.CheckpointID != checkpoint || head.Anchor.CheckpointID != checkpoint ||
		head.Anchor.CommitSeq != 8 || head.Revision != 9 || head.NodeCount() != len(doc.Nodes) {
		t.Fatalf("missing committed layout: %+v", head)
	}
	result.PreparedLayout = head
	data, err := json.Marshal(result)
	if err != nil || strings.Contains(string(data), checkpoint.String()) {
		t.Fatal("a volatile cache handle leaked into the stored receipt")
	}
	for _, change := range []func(*canvas.YjsReceipt){
		func(r *canvas.YjsReceipt) { r.Status = canvas.YjsReceiptStatusRejected }, func(r *canvas.YjsReceipt) { r.Epoch = uuid.New() },
		func(r *canvas.YjsReceipt) { r.CommitSeq-- }, func(r *canvas.YjsReceipt) { r.ContentRevision-- }, func(r *canvas.YjsReceipt) { r.GraphHash = "other" },
	} {
		other := result
		change(&other)
		if canvas.CommittedLayout(doc, candidate, other) != nil {
			t.Fatal("stale or uncommitted head")
		}
	}
	candidate.State = make([]byte, domain.MaxDocumentBytes)
	if canvas.CommittedLayout(doc, candidate, result) != nil {
		t.Fatal("no room for layout tail")
	}
	candidate.State = []byte{1}
	candidate.PositionCheckpointID = nil
	if canvas.CommittedLayout(doc, candidate, result) != nil {
		t.Fatal("older runtime did not prepare a layout")
	}
}

func TestTextEditsAreBoundToOneFreshNode(t *testing.T) {
	b := canvas.PositionBase{YjsBinding: canvas.YjsBinding{CommitSeq: 5}}
	u := canvas.YjsUpdate{RequireGuard: true, Guard: &canvas.YjsWriteGuard{BaseSeq: 5}}
	id := uuid.New()
	p := "node/" + id.String() + "/"
	groups := &canvas.YjsConflictGroups{Reads: []string{p + "life"}, Writes: []string{p + "native"}}
	c := canvas.PositionCandidate{Text: &canvas.TextEdit{Kind: "draft", ID: id, Groups: groups}}
	if !c.ValidFor(b, u) || c.ValidLayoutBatch() {
		t.Fatal("draft must use exactly one field group")
	}
	u.Guard.BaseSeq--
	if c.ValidFor(b, u) {
		t.Fatal("stale draft accepted")
	}
	u.Guard.BaseSeq++
	groups.Writes = append(groups.Writes, "node/"+uuid.NewString()+"/native")
	if c.ValidFor(b, u) {
		t.Fatal("foreign field accepted")
	}
	c.Text.Kind, c.Text.Groups = "body", &canvas.YjsConflictGroups{}
	if !c.ValidFor(b, u) {
		t.Fatal("plain body not admitted")
	}
	c.Moves = []domain.PositionChange{{ID: id}}
	if c.ValidFor(b, u) {
		t.Fatal("mixed body and position")
	}
}

// Observe admission at the store and runtime boundaries. A slow-path read is
// distinguishable from a rejected write, without exporting the in-memory budget.
type checkpointProbe struct {
	canvas.YjsStore
	canvas.YjsRuntime
	state                                   canvas.YjsState
	loaded, warm                            bool
	commits, attempts, textBytes, foldBytes int
}

var errFullSnapshot = errors.New("read full projection for general admission")

func newCheckpointProbe(baseBytes, projectionBytes int, tail ...int) *checkpointProbe {
	id := uuid.New()
	w, h := 320., 180.
	doc := domain.Document{ID: id, SchemaVersion: canvas.SchemaVersion, Revision: 1, Nodes: []domain.Node{{ID: uuid.New(), Title: "正文", NodeType: "text", Width: &w, Height: &h}}}
	state := canvas.YjsState{
		CheckpointID:    uuid.New(),
		YjsBinding:      canvas.YjsBinding{DocumentID: id, Epoch: uuid.New()},
		State:           make([]byte, baseBytes),
		CommandDocument: doc, Document: canvas.Snapshot(doc),
	}
	state.Document.Name = strings.Repeat("a", projectionBytes)
	for _, n := range tail {
		state.PositionTail = append(state.PositionTail, make([]byte, n))
	}
	return &checkpointProbe{state: state}
}

func (p *checkpointProbe) LoadYjs(context.Context, identity.Principal, uuid.UUID) (canvas.YjsState, error) {
	if p.loaded {
		return canvas.YjsState{}, errFullSnapshot
	}
	p.loaded = true
	return p.state, nil
}
func (*checkpointProbe) ResolveYjs(context.Context, identity.Principal, uuid.UUID, canvas.YjsUpdate) (*canvas.YjsReceipt, error) {
	return nil, nil
}
func (*checkpointProbe) RetainPositions(context.Context, canvas.PositionBase) (bool, error) {
	return true, nil
}
func (p *checkpointProbe) Materialize(_ context.Context, _ canvas.PositionBase, state []byte, _ [][]byte, warm bool) ([]byte, bool, error) {
	p.warm = warm
	return state, warm, nil
}
func digestCheckpointBytes(data []byte) string {
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}
func (p *checkpointProbe) PreparePositions(_ context.Context, b canvas.PositionBase, u canvas.YjsUpdate) (canvas.PositionCandidate, error) {
	p.attempts++
	c := canvas.PositionCandidate{NextID: uuid.New(), UpdateID: u.UpdateID, PayloadHash: u.PayloadHash, GraphHash: strings.Repeat("a", 64)}
	id := p.state.Document.Nodes[0].ID
	if p.textBytes > 0 {
		text := strings.Repeat("a", p.textBytes)
		c.Text = &canvas.TextEdit{Kind: "body", ID: id, Config: domain.NodeConfig{Text: &text}, Groups: &canvas.YjsConflictGroups{}}
	} else {
		c.Moves = []domain.PositionChange{{ID: id}}
	}
	if b.Checkpoint() {
		c.Folded = make([]byte, p.foldBytes)
		c.FoldedHash = digestCheckpointBytes(c.Folded)
	}
	return c, nil
}
func (p *checkpointProbe) CommitPositions(_ context.Context, _ identity.Principal, b canvas.PositionBase, _ canvas.YjsUpdate, c canvas.PositionCandidate) (canvas.YjsReceipt, bool, error) {
	p.commits++
	return canvas.YjsReceipt{Status: canvas.YjsReceiptStatusAccepted, CommitSeq: b.CommitSeq + 1, ContentRevision: b.Revision + 1, GraphHash: c.GraphHash}, true, nil
}

func (p *checkpointProbe) open(t *testing.T) *canvas.YjsService {
	t.Helper()
	service := canvas.NewYjsService(p, p)
	if _, err := service.Load(t.Context(), identity.Principal{}, p.state.DocumentID); err != nil {
		t.Fatal(err)
	}
	return service
}

func (p *checkpointProbe) submit(t *testing.T, service *canvas.YjsService, size int) error {
	t.Helper()
	data := make([]byte, size)
	u := canvas.YjsUpdate{SessionID: uuid.New(), Epoch: p.state.Epoch, UpdateID: uuid.New(), Update: data, PayloadHash: digestCheckpointBytes(data), RequireGuard: true, Guard: &canvas.YjsWriteGuard{BaseSeq: p.state.CommitSeq + canvas.Revision(p.commits)}}
	_, err := service.Submit(t.Context(), identity.Principal{}, p.state.DocumentID, u)
	return err
}

func TestPositionEligibilityReservesReplayAndProjectionSpace(t *testing.T) {
	const maxBase = domain.MaxDocumentBytes - (512 << 10) - canvas.MaxPositionBytes
	for _, tc := range []struct {
		name             string
		base, projection int
		tail             []int
		warm             bool
		size             int
		commit           bool
	}{
		{"large base", 6 << 20, 0, nil, true, canvas.MaxPositionBytes, true},
		{"small checkpoint", 128<<10 - 1, 0, nil, true, 48, true},
		{"uninitialized", 0, 0, nil, false, 48, false},
		{"actual replay", 6 << 20, 5 << 20, nil, true, 48, true},
		{"tight envelope", 6 << 20, (5 << 20) + (512 << 10), nil, true, 48, true},
		{"no headroom", 6 << 20, (6 << 20) - (32 << 10), nil, false, 48, false},
		{"oversized projection", 4 << 20, 6 << 20, nil, false, 48, false},
		{"binary reserve", maxBase + 1, 0, nil, false, 48, false},
		{"exact reserve", maxBase, 0, nil, true, canvas.MaxPositionBytes, true},
		{"oversized update", maxBase, 0, nil, true, canvas.MaxPositionBytes + 1, false},
		{"remaining tail", 7 << 20, 0, []int{canvas.MaxFoldedPositionBytes - 48}, true, 48, true},
		{"exceeds tail", 7 << 20, 0, []int{canvas.MaxFoldedPositionBytes - 48}, true, 49, false},
		{"spent reserve", 7 << 20, 0, []int{canvas.MaxFoldedPositionBytes - 48, 49}, false, 48, false},
		{"too many patches", 4 << 20, 0, make([]int, canvas.MaxPositionTail+1), false, 48, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := newCheckpointProbe(tc.base, tc.projection, tc.tail...)
			service := p.open(t)
			if p.warm != tc.warm {
				t.Fatalf("warm=%v want %v", p.warm, tc.warm)
			}
			err := p.submit(t, service, tc.size)
			if tc.commit {
				if err != nil || p.commits != 1 {
					t.Fatalf("admit: commits=%d err=%v", p.commits, err)
				}
			} else if !errors.Is(err, errFullSnapshot) || p.commits != 0 {
				t.Fatalf("expected fallback, commits=%d err=%v", p.commits, err)
			}
		})
	}
}

func TestPositionFoldCannotExceedRemainingSnapshotBudget(t *testing.T) {
	p := newCheckpointProbe(domain.MaxDocumentBytes-(512<<10)-canvas.MaxPositionBytes, 0, 1)
	p.state.CommitSeq = canvas.MaxPositionTail - 1
	p.foldBytes = canvas.MaxPositionBytes + 1
	service := p.open(t)
	for range 2 {
		if err := p.submit(t, service, 8); !errors.Is(err, errFullSnapshot) {
			t.Fatalf("expected fallback: %v", err)
		}
	}
	if p.commits != 0 || p.attempts != 1 {
		t.Fatalf("oversized fold must retire the index before commit: attempts=%d commits=%d", p.attempts, p.commits)
	}
}

func TestTextProjectionGrowthSurvivesCheckpointFold(t *testing.T) {
	p := newCheckpointProbe(1<<20, 0, 10)
	p.state.CommitSeq = canvas.MaxPositionTail - 4
	p.textBytes, p.foldBytes = 30<<10, 512
	service := p.open(t)
	for range 12 {
		if err := p.submit(t, service, 32); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.submit(t, service, 32); !errors.Is(err, errFullSnapshot) || p.commits != 12 {
		t.Fatalf("projection growth exceeded budget: commits=%d err=%v", p.commits, err)
	}
}
