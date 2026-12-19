package canvas_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestYjsPositionHistoryReplayRollbackAndRestore(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Incremental"})
	if err != nil {
		t.Fatal(err)
	}
	id := doc.ID
	node := seedPerformanceNodes(t, db, store, actor, id, 200)
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, id, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(initial.State) < 128<<10 {
		t.Fatalf("fixture too small: %d", len(initial.State))
	}
	updates := generatePerformanceUpdates(t, initial, node, "drag", 4)
	client := uuid.New()
	for i := range updates {
		updates[i].Epoch, updates[i].UpdateID, updates[i].SessionID = initial.Epoch, uuid.New(), client
		updates[i].Guard = &canvas.YjsWriteGuard{BaseSeq: canvas.Revision(i)}
		updates[i].RequireGuard = true
	}
	accept := func(u canvas.YjsUpdate, seq canvas.Revision) {
		t.Helper()
		got, e := service.Submit(ctx, actor, id, u)
		if e != nil || got.Status != "accepted" || got.CommitSeq != seq {
			t.Fatalf("seq=%d got=%d %s err=%v", seq, got.CommitSeq, got.Code, e)
		}
	}
	accept(updates[0], 1)
	accept(updates[0], 1)
	accept(updates[1], 2)
	headAtTwo, err := service.Head(ctx, actor, id)
	if err != nil {
		t.Fatal(err)
	}
	rangeRequest := canvas.YjsDeltaRange{Epoch: initial.Epoch, FromRevision: initial.Document.Revision, Head: headAtTwo, Positions: true}
	compact, err := service.Deltas(ctx, actor, id, rangeRequest)
	if err != nil || len(compact) != 2 {
		t.Fatalf("position deltas: %v", err)
	}
	for i, d := range compact {
		if len(d.Positions) != 1 || d.Positions[0].ID != node || d.Positions[0].Before.X != float64(i) || d.Positions[0].After.X != float64(i+1) || len(d.Document.Nodes) != 0 || len(d.Document.Edges) != 0 {
			t.Fatalf("unexpected payload for position %d", i)
		}
	}
	rangeRequest.Positions = false
	legacy, err := service.Deltas(ctx, actor, id, rangeRequest)
	if err != nil || len(legacy) != 2 {
		t.Fatalf("legacy delta: %v", err)
	}
	for i, d := range legacy {
		if len(d.Positions) != 0 || len(d.Document.Nodes) != 1 || d.Document.Nodes[0].ID != node || d.Document.Nodes[0].X != float64(i+1) || d.Document.Nodes[0].Config.Text == nil {
			t.Fatalf("wrong legacy projection for step %d", i+1)
		}
	}
	var totals struct{ Count, Bytes, JSONBytes int64 }
	err = db.Raw(`SELECT count(*) AS count,sum(octet_length(c.state)) AS bytes,sum(octet_length(v.document_json::text)) AS json_bytes FROM canvas.collab_version v JOIN canvas.collab_checkpoint c ON c.document_id=v.document_id AND c.id=v.state_id WHERE v.document_id=? AND v.revision>3`, id).Scan(&totals).Error
	if err != nil || totals.Count != 2 || totals.Bytes > 1024 || totals.JSONBytes > 2048 {
		t.Fatalf("unexpected full write: %+v %v", totals, err)
	}
	versions, err := service.Versions(ctx, actor, id, 0)
	if err != nil || len(versions) != 3 {
		t.Fatalf("versions=%+v err=%v", versions, err)
	}
	check := func(d canvas.DocumentDTO, x float64) {
		t.Helper()
		if len(d.Nodes) != len(initial.Document.Nodes) {
			t.Fatal("lost nodes")
		}
		for _, n := range d.Nodes {
			if n.ID == node {
				if n.X != x {
					t.Fatalf("x=%v want %v", n.X, x)
				}
				return
			}
		}
		t.Fatal("missing node")
	}
	for i, v := range versions {
		snapshot, e := service.Version(ctx, actor, id, v.ID)
		if e != nil {
			t.Fatal(e)
		}
		check(snapshot, float64(2-i))
	}
	// Every reader must fail closed on a damaged prefix, even if the head
	// is still in memory. All fault injections are rolled back.
	for _, scenario := range []struct {
		name, sql string
		history   bool
	}{
		{"payload mismatch", "UPDATE canvas.collab_update SET payload_hash=repeat('a',64) WHERE document_id=? AND commit_seq=1", false},
		{"sequence gap", "DELETE FROM canvas.collab_update WHERE document_id=? AND commit_seq=1", false},
		{"history mismatch", `UPDATE canvas.collab_version SET document_json=jsonb_set(document_json,'{moves,0,before,x}','-1'::jsonb) WHERE document_id=? AND commit_seq=1`, true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			tx := db.Begin()
			defer tx.Rollback()
			write := tx.Exec(scenario.sql, id)
			if write.Error != nil || write.RowsAffected != 1 {
				t.Fatalf("inject: %v (%d)", write.Error, write.RowsAffected)
			}
			reader := canvas.NewYjsService(canvasStore(tx), canvasfixture.RuntimeClient(t))
			if scenario.history {
				if _, err := reader.Version(ctx, actor, id, versions[0].ID); !operationRejected(err, "version_unavailable") {
					t.Fatalf("damaged history: %v", err)
				}
			} else if _, err := reader.Load(ctx, actor, id); err == nil {
				t.Fatal("served incomplete state")
			}
		})
	}
	// No process cache may be needed to serve a contiguous full snapshot.
	service = canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	cold, err := service.Load(ctx, actor, id)
	if err != nil || cold.CommitSeq != 2 || bytes.Equal(cold.State, initial.State) {
		t.Fatalf("cold replay: %v", err)
	}
	check(cold.Document, 2)
	name := "position_fault_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err = db.Exec(fmt.Sprintf(`CREATE FUNCTION canvas.%s() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.document_id='%s'::uuid THEN RAISE EXCEPTION 'position fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER %s BEFORE INSERT ON canvas.collab_receipt FOR EACH ROW EXECUTE FUNCTION canvas.%s()`, name, id, name, name)).Error; err != nil {
		t.Fatal(err)
	}
	dropFault := func() {
		db.Exec(fmt.Sprintf(`DROP TRIGGER IF EXISTS %s ON canvas.collab_receipt; DROP FUNCTION IF EXISTS canvas.%s()`, name, name))
	}
	t.Cleanup(dropFault)
	if _, err = service.Submit(ctx, actor, id, updates[2]); err == nil {
		t.Fatal("receipt fault did not roll back")
	}
	dropFault()
	prior, err := service.Load(ctx, actor, id)
	if err != nil || prior.CommitSeq != 2 || !bytes.Equal(prior.State, cold.State) {
		t.Fatalf("candidate leaked through rollback: %v", err)
	}
	check(prior.Document, 2)
	accept(updates[2], 3)
	// A stale, different writer using the same geometry must be fenced.
	stale := updates[3]
	stale.SessionID = uuid.New()
	stale.UpdateID = uuid.New()
	stale.Guard = &canvas.YjsWriteGuard{BaseSeq: 2}
	rejected, err := service.Submit(ctx, actor, id, stale)
	if err != nil || rejected.Code != "FIELD_CONFLICT" {
		t.Fatalf("stale %s %v", rejected.Code, err)
	}
	accept(updates[3], 4)
	head, err := service.Load(ctx, actor, id)
	if err != nil {
		t.Fatal(err)
	}
	check(head.Document, 4)
	edit := yjsEdit(t, head, node, "after", false)
	accept(edit, 5)
	restore := canvas.YjsRestore{ID: uuid.New(), SessionID: client, VersionID: versions[1].ID, Epoch: initial.Epoch, CommitSeq: 5}
	restored, err := service.RestoreVersion(ctx, actor, id, restore)
	if err != nil || restored.Epoch == initial.Epoch {
		t.Fatalf("restore: %v", err)
	}
	after, err := service.Load(ctx, actor, id)
	if err != nil {
		t.Fatal(err)
	}
	check(after.Document, 1)
}

func TestYjsPositionBoundedHistoryAcrossRestart(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Position checkpoints"})
	if err != nil {
		t.Fatal(err)
	}
	node := seedPerformanceNodes(t, db, store, actor, doc.ID, 200)
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, doc.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	updates := generatePerformanceUpdates(t, initial, node, "drag", 2*canvas.MaxPositionTail+2)
	client := uuid.New()
	for i, u := range updates {
		if i == 10 || i == canvas.MaxPositionTail || i == 2*canvas.MaxPositionTail { // A first submit after eviction must not start a full chain.
			service = canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
		}
		u.Epoch, u.UpdateID, u.SessionID = initial.Epoch, uuid.New(), client
		u.Guard = &canvas.YjsWriteGuard{BaseSeq: canvas.Revision(i)}
		u.RequireGuard = true
		got, e := service.Submit(ctx, actor, doc.ID, u)
		if e != nil || got.Status != "accepted" || got.CommitSeq != canvas.Revision(i+1) {
			t.Fatalf("step %d: %s %v", i+1, got.Code, e)
		}
	}
	var full []int64
	if err := db.Raw("SELECT commit_seq FROM canvas.collab_version WHERE document_id=? AND NOT jsonb_exists(document_json,'position_base_revision') ORDER BY commit_seq", doc.ID).Scan(&full).Error; err != nil || len(full) != 1 || full[0] != 0 {
		t.Fatalf("unbounded or premature checkpoint: %v %v", full, err)
	}
	var summaries struct{ Count, Bytes int64 }
	if err := db.Raw(`SELECT count(*) AS count,max(octet_length(c.state)) AS bytes FROM canvas.collab_version v JOIN canvas.collab_checkpoint c ON c.id=v.state_id AND c.document_id=v.document_id WHERE v.document_id=? AND jsonb_exists(v.document_json,'folded')`, doc.ID).Scan(&summaries).Error; err != nil || summaries.Count != 2 || summaries.Bytes > 4096 {
		t.Fatalf("summary checkpoints: %+v %v", summaries, err)
	}
	service = canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	current, err := service.Load(ctx, actor, doc.ID)
	if err != nil || current.CommitSeq != canvas.Revision(len(updates)) {
		t.Fatalf("cold tail: %v", err)
	}
	versions, err := service.Versions(ctx, actor, doc.ID, 0)
	if err != nil || len(versions) < 4 {
		t.Fatalf("missing versions: %v", err)
	}
	for i, v := range versions[:4] {
		snapshot, e := service.Version(ctx, actor, doc.ID, v.ID)
		if e != nil {
			t.Fatal(e)
		}
		found := false
		for _, n := range snapshot.Nodes {
			if n.ID == node && n.X == float64(len(updates)-i) {
				found = true
			}
		}
		if !found || len(snapshot.Nodes) != 200 {
			t.Fatalf("incorrect history either side of checkpoint at %d", i)
		}
	}
}

type pausedPositionStore struct {
	*pgcanvas.Store
	first    uuid.UUID
	prepared chan struct{}
	resume   chan struct{}
	reads    atomic.Int32
}

func (p *pausedPositionStore) LoadYjs(ctx context.Context, a identity.Principal, id uuid.UUID) (canvas.YjsState, error) {
	p.reads.Add(1)
	return p.Store.LoadYjs(ctx, a, id)
}
func (p *pausedPositionStore) CommitPositions(ctx context.Context, a identity.Principal, b canvas.PositionBase, u canvas.YjsUpdate, c canvas.PositionCandidate) (canvas.YjsReceipt, bool, error) {
	if u.UpdateID == p.first {
		select {
		case p.prepared <- struct{}{}:
		default:
		}
		select {
		case <-p.resume:
		case <-ctx.Done():
			return canvas.YjsReceipt{}, false, ctx.Err()
		}
	}
	return p.Store.CommitPositions(ctx, a, b, u, c)
}

func TestYjsConcurrentDifferentPositionsWaitForTheCommittedIndex(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	p := &pausedPositionStore{Store: canvasStore(db), prepared: make(chan struct{}, 1), resume: make(chan struct{})}
	doc, err := canvas.NewService(p).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Concurrent positions"})
	if err != nil {
		t.Fatal(err)
	}
	seedPerformanceNodes(t, db, p.Store, actor, doc.ID, 200)
	service := canvas.NewYjsService(p, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, doc.ID, 3)
	if err != nil {
		t.Fatal(err)
	}
	move := func(i int) canvas.YjsUpdate {
		// Independent Yjs clients must not share the performance fixture's
		// fixed client clock, even if their session identifiers differ.
		n := initial.Document.Nodes[i]
		u := guardedNodeUpdate(t, initial, n.ID, uuid.New(), map[string]any{
			"nodeEdit": map[string]any{"position": map[string]float64{"x": n.X + 1, "y": n.Y}},
		})
		u.RequireGuard = true
		return u
	}
	first, second := move(0), move(1)
	p.first = first.UpdateID
	p.reads.Store(0)
	result := make(chan error, 1)
	go func() {
		receipt, err := service.Submit(ctx, actor, doc.ID, first)
		if err == nil && receipt.CommitSeq != 1 {
			err = fmt.Errorf("unexpected first receipt at %d", receipt.CommitSeq)
		}
		result <- err
	}()
	select {
	case <-p.prepared:
	case err := <-result:
		t.Fatalf("no position candidate: %v", err)
	case <-time.After(5 * time.Second):
		close(p.resume)
		t.Fatal("first candidate did not reach commit")
	}
	// The writer's next checkpoint is speculative. A different node cannot
	// borrow it or trigger a full reload while waiting. Cancellation is local.
	wait, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
	_, waitingErr := service.Submit(wait, actor, doc.ID, second)
	cancel()
	close(p.resume)
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if !errors.Is(waitingErr, context.DeadlineExceeded) {
		t.Fatalf("waiting for first commit: %v", waitingErr)
	}
	applied, err := service.Submit(ctx, actor, doc.ID, second)
	if err != nil || applied.CommitSeq != 2 || applied.Status != canvas.YjsReceiptStatusAccepted || p.reads.Load() != 0 {
		t.Fatalf("second commit=%d status=%s full reads=%d error=%v", applied.CommitSeq, applied.Status, p.reads.Load(), err)
	}
	reloaded, err := service.Load(ctx, actor, doc.ID)
	if err != nil || reloaded.CommitSeq != 2 {
		t.Fatalf("reopen error=%v seq=%d", err, reloaded.CommitSeq)
	}
	for i := range 2 {
		if reloaded.Document.Nodes[i].X != initial.Document.Nodes[i].X+1 {
			t.Fatalf("lost node %d", i)
		}
	}
}
