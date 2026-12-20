package canvas_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestYjsCreationHistoryRejectsReusedNodeAndEdgeIDs(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	service := canvasfixture.NewService(canvasStore(db))
	doc, err := service.Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Identity history"})
	if err != nil {
		t.Fatal(err)
	}
	a, b, old := resourceNode("text"), resourceNode("text"), resourceNode("text")
	nodes := canvasfixture.Nodes([]domain.Node{a, b})
	edge := domain.Edge{ID: uuid.New(), EdgeType: "annotation", SourceNodeID: a.ID, TargetNodeID: b.ID}
	oldNode := canvasfixture.Nodes([]domain.Node{old})
	oldEdge := canvasfixture.Edges([]domain.Edge{edge})
	// Only the command log knows these IDs. An existing node or edge row
	// would reject reuse even if the history lookup silently missed it.
	history, err := json.Marshal(map[string]any{"operations": canvasfixture.Concat(oldNode, oldEdge)})
	if err != nil {
		t.Fatal(err)
	}
	if err = db.WithContext(ctx).Exec(`INSERT INTO canvas.command_log(id,document_id,revision,commands,operation_version)
VALUES(?,?,?,?::jsonb,1)`, uuid.New(), doc.ID, doc.Revision, string(history)).Error; err != nil {
		t.Fatal(err)
	}
	edit := func(ops []domain.Operation) error {
		_, e := service.Edit(ctx, actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{
			ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: doc.Revision, Operations: ops,
		})
		return e
	}
	if err = edit(oldNode); !operationRejected(err, "id_conflict") {
		t.Fatalf("reused node: %v", err)
	}
	if err = edit(canvasfixture.Concat(nodes, oldEdge)); !operationRejected(err, "id_conflict") {
		t.Fatalf("reused edge: %v", err)
	}
	edge.ID = uuid.New()
	if err = edit(canvasfixture.Concat(nodes, canvasfixture.Edges([]domain.Edge{edge}))); err != nil {
		t.Fatalf("new identities after rejected batch: %v", err)
	}
}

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
	t.Run("ordered storage keys keep distinct delivery identities", func(t *testing.T) {
		// One row per event. Replaying the first update must not create
		// another revision, audit entry or delivery identity.
		var rows []struct {
			VersionID, StateID, LogID, EventID uuid.UUID
			PayloadID                          string
		}
		err := db.WithContext(t.Context()).Raw(`SELECT v.id AS version_id,v.state_id,l.id AS log_id,
 o.id AS event_id,o.payload->>'event_id' AS payload_id
FROM canvas.collab_version v JOIN canvas.command_log l USING(document_id,revision)
JOIN infra.outbox o ON o.payload->'data'->>'document_id'=v.document_id::text
 AND o.payload->'data'->>'revision'=v.revision::text
WHERE v.document_id=? AND v.commit_seq>0
 AND o.topic IN ('glowloom.canvas.collaboration_committed','glowloom.canvas.document_changed')`, id).Scan(&rows).Error
		if err != nil || len(rows) != 4 {
			t.Fatalf("expected two events per revision, got %d: %v", len(rows), err)
		}
		seen := make(map[uuid.UUID]bool)
		for _, row := range rows {
			if row.PayloadID != row.EventID.String() || seen[row.EventID] {
				t.Fatal("unexpected event identity")
			}
			seen[row.EventID] = true
			for _, key := range []uuid.UUID{row.VersionID, row.StateID, row.LogID, row.EventID} {
				if key.Version() != 7 {
					t.Errorf("unexpected position storage key version %d", key.Version())
				}
			}
		}
	})
	headAtTwo, err := service.Head(ctx, actor, id)
	if err != nil {
		t.Fatal(err)
	}
	rangeRequest := canvas.YjsDeltaRange{Epoch: initial.Epoch, FromRevision: initial.Document.Revision, Head: headAtTwo, Positions: true}
	t.Run("cursor uses one authorized head", func(t *testing.T) {
		var lookups atomic.Int32
		const callback = "test:count-canvas-bindings"
		if err := db.Callback().Query().After("gorm:query").Register(callback, func(query *gorm.DB) {
			if strings.Contains(query.Statement.SQL.String(), `SELECT "project_id" FROM "canvas"."document"`) {
				lookups.Add(1)
			}
		}); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if err := db.Callback().Query().Remove(callback); err != nil {
				t.Error(err)
			}
		})
		cursor := rangeRequest
		cursor.Head = canvas.YjsHead{Epoch: uuid.New(), CommitSeq: 500}
		head, changes, e := service.Changes(ctx, actor, id, cursor)
		if e != nil || head != headAtTwo || lookups.Load() != 1 || len(changes) != 2 ||
			len(changes[1].Positions) != 1 || !changes[1].Document.Permissions.Write {
			t.Fatalf("head=%+v lookups=%d updates=%d err=%v", head, lookups.Load(), len(changes), e)
		}
		for _, stale := range []canvas.YjsDeltaRange{
			{}, {Epoch: uuid.New()}, {Epoch: initial.Epoch, FromRevision: 999},
			{Epoch: initial.Epoch, FromSeq: head.CommitSeq, FromRevision: head.Revision},
		} {
			current, updates, err := service.Changes(ctx, actor, id, stale)
			if err != nil || current != head || len(updates) != 0 {
				t.Fatalf("stale or current cursor returned changes: %d, %v", len(updates), err)
			}
		}
		other := actor
		other.OrgID, other.ScopeID = uuid.New(), uuid.New()
		if _, updates, err := service.Changes(ctx, other, id, rangeRequest); err == nil || len(updates) != 0 {
			t.Fatal("returned a head or deltas outside the authorized scope")
		}
	})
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

func TestYjsPositionBatchAdvancesOneRevision(t *testing.T) {
	t.Run("single node below 128 KiB", func(t *testing.T) { checkPositionBatch(t, 1) })
	t.Run("full batch", func(t *testing.T) { checkPositionBatch(t, 200) })
}

func checkPositionBatch(t *testing.T, size int) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Group move"})
	if err != nil {
		t.Fatal(err)
	}
	node := seedPerformanceNodes(t, db, store, actor, doc.ID, size)
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, doc.ID, canvas.Revision(1+(size+99)/100))
	if err != nil {
		t.Fatal(err)
	}
	if size == 1 && len(initial.State) >= 128<<10 {
		t.Fatal("single node fixture must exercise the small checkpoint path")
	}
	want := min(size, domain.MaxPositionChanges)
	update := generatePerformanceUpdates(t, initial, node, "drag_batch", 1)[0]
	update.Epoch, update.SessionID, update.UpdateID = initial.Epoch, uuid.New(), uuid.New()
	update.Guard, update.RequireGuard = &canvas.YjsWriteGuard{BaseSeq: initial.CommitSeq}, true
	got, err := service.Submit(ctx, actor, doc.ID, update)
	if err != nil || got.Status != "accepted" || got.ContentRevision != initial.Document.Revision+1 {
		t.Fatalf("batch acceptance: %s %s %v", got.Status, got.Code, err)
	}
	head, deltas, err := service.Changes(ctx, actor, doc.ID, canvas.YjsDeltaRange{
		Epoch: initial.Epoch, FromSeq: initial.CommitSeq, FromRevision: initial.Document.Revision, Positions: true,
	})
	if err != nil || head.CommitSeq != initial.CommitSeq+1 || len(deltas) != 1 || len(deltas[0].Positions) != want || len(deltas[0].Document.Nodes) != 0 {
		t.Fatalf("batch delta: %d updates, %v", len(deltas), err)
	}
	loaded, err := service.Load(ctx, actor, doc.ID)
	if err != nil || len(loaded.Document.Nodes) != len(initial.Document.Nodes) {
		t.Fatalf("reopen batch: %v", err)
	}
	moved := 0
	for i, n := range loaded.Document.Nodes {
		before := initial.Document.Nodes[i]
		if n.ID != before.ID {
			t.Fatal("node order changed")
		}
		if n.X == before.X && n.Y == before.Y {
			continue
		}
		if n.X != before.X+1.5 || n.Y != before.Y-2.75 {
			t.Fatalf("unexpected translation of %s", n.ID)
		}
		moved++
	}
	if moved != want {
		t.Fatalf("persisted %d placements, want %d", moved, want)
	}
}

func TestYjsMediaFitMatchesFullProjection(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		n := resourceNode(kind)
		doc := domain.Document{ID: uuid.New(), ProjectID: uuid.New(), Name: "Fit", SchemaVersion: canvas.SchemaVersion, Revision: 1, Nodes: []domain.Node{n}}
		remote := canvas.Snapshot(doc)
		remote.Nodes[0].Height = ptr(90.125)
		full, err := canvas.EvaluateYjsProjection(doc, remote)
		if err != nil {
			t.Fatal(err)
		}
		fit := domain.SizeChange{ID: n.ID, Before: domain.Dimensions{Width: 160, Height: 100}, After: domain.Dimensions{Width: 160, Height: 90.125}}
		_, out, err := domain.ApplyMediaSizes(doc, []domain.SizeChange{fit})
		if err != nil || !reflect.DeepEqual(full.Outcome.Effects, out.Effects) || !reflect.DeepEqual(full.Outcome.Changes, out.Changes) || !reflect.DeepEqual(full.Outcome.Document, out.Document) {
			t.Fatalf("%s size rules diverged: %v %+v %+v", kind, err, out.Changes, full.Outcome.Changes)
		}
		for _, change := range []func(*domain.Node, *domain.SizeChange){
			func(n *domain.Node, _ *domain.SizeChange) { n.ParentID = ptr(uuid.New()) },
			func(n *domain.Node, _ *domain.SizeChange) { n.LastOperationID = ptr(uuid.New()) },
			func(n *domain.Node, _ *domain.SizeChange) { n.Config.Editor = &domain.EditorConfig{} },
			func(n *domain.Node, _ *domain.SizeChange) { n.RefID = nil },
			func(n *domain.Node, _ *domain.SizeChange) { n.Height = nil },
			func(n *domain.Node, _ *domain.SizeChange) { n.NodeType = domain.NodeTypeText },
			func(_ *domain.Node, c *domain.SizeChange) { c.Before.Width++ },
			func(_ *domain.Node, c *domain.SizeChange) { c.After.Width++ },
			func(_ *domain.Node, c *domain.SizeChange) { c.After.Height = 39.99 },
			func(_ *domain.Node, c *domain.SizeChange) { c.After = c.Before },
		} {
			bad := fit
			doc.Nodes[0] = n
			change(&doc.Nodes[0], &bad)
			if _, _, err = domain.ApplyMediaSizes(doc, []domain.SizeChange{bad}); err == nil {
				t.Fatal("ineligible media fit accepted")
			}
		}
	}
}

func TestYjsMediaFitsAndMovesShareHistoryAcrossCheckpoint(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Media fits"})
	if err != nil {
		t.Fatal(err)
	}
	seedPerformanceNodes(t, db, store, actor, doc.ID, 200)
	asset := seedCanvasMedia(t, db, project, "image")
	media := make([]domain.Node, domain.MaxMediaSizeChanges)
	for i := range media {
		media[i] = resourceNode("image")
		media[i].RefID = &asset
	}
	seeder := canvasfixture.NewLegacySeeder(db, store)
	if _, err = seeder.Submit(ctx, actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{Operations: canvasfixture.Nodes(media)}); err != nil {
		t.Fatal(err)
	}
	counted := &pausedPositionStore{Store: store}
	service := canvas.NewYjsService(counted, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, doc.ID, 4)
	if err != nil {
		t.Fatal(err)
	}
	modes := make([]string, canvas.MaxPositionTail+2)
	for i := range modes {
		modes[i] = "drag"
	}
	modes[0], modes[canvas.MaxPositionTail-1], modes[canvas.MaxPositionTail] = "fit_batch", "fit_batch", "fit_batch"
	updates := offlineFixtureUpdates(t, initial, media[0].ID, modes)
	for i, u := range updates {
		u.RequireGuard, u.Guard = true, &canvas.YjsWriteGuard{BaseSeq: canvas.Revision(i)}
		beforeReads := counted.reads.Load()
		rejectStale := i == 1 || i == canvas.MaxPositionTail-1
		if rejectStale {
			stale := u
			stale.UpdateID, stale.SessionID, stale.Guard = uuid.New(), uuid.New(), &canvas.YjsWriteGuard{BaseSeq: canvas.Revision(i - 1)}
			if got, e := service.Submit(ctx, actor, doc.ID, stale); e != nil || got.Code != "FIELD_CONFLICT" || got.CommitSeq != canvas.Revision(i) {
				t.Fatalf("layout conflict at %d: %s %v", i, got.Code, e)
			}
		}
		got, e := service.Submit(ctx, actor, doc.ID, u)
		if e != nil || got.Status != "accepted" || got.CommitSeq != canvas.Revision(i+1) {
			t.Fatalf("step %d: %s %v", i+1, got.Code, e)
		}
		if rejectStale && counted.reads.Load() != beforeReads {
			t.Fatalf("a rejected change consumed the committed layout index at %d", i)
		}
		if i == 0 {
			_, ds, e := service.Changes(ctx, actor, doc.ID, canvas.YjsDeltaRange{Epoch: initial.Epoch, FromRevision: initial.Document.Revision})
			if e != nil || len(ds) != 1 || len(ds[0].Document.Nodes) != len(media) || len(ds[0].Positions) != 0 {
				t.Fatalf("expected exactly the fitted media in a standard delta: %v", e)
			}
		}
	}
	var full int
	if e := db.Raw("SELECT count(*) FROM canvas.collab_version WHERE document_id=? AND NOT jsonb_exists(document_json,'position_base_revision')", doc.ID).Scan(&full).Error; e != nil || full != 1 {
		t.Fatalf("full versions: %d %v", full, e)
	}
	reader := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	current, err := reader.Load(ctx, actor, doc.ID)
	if err != nil || current.CommitSeq != canvas.Revision(len(modes)) {
		t.Fatalf("cold reopen: %v", err)
	}
	versions, err := reader.Versions(ctx, actor, doc.ID, 0)
	if err != nil || len(versions) < 4 {
		t.Fatalf("versions: %v", err)
	}
	for i, v := range versions[:4] {
		snapshot, e := reader.Version(ctx, actor, doc.ID, v.ID)
		if e != nil {
			t.Fatal(e)
		}
		if i == 0 && !reflect.DeepEqual(snapshot.Nodes, current.Document.Nodes) {
			t.Fatal("history diverged from live rows")
		}
		found := 0
		for _, n := range snapshot.Nodes {
			if n.NodeType != "image" {
				continue
			}
			x := 0.0
			if n.ID == media[0].ID {
				x = float64(canvas.MaxPositionTail - 2)
				if i == 0 {
					x++
				}
			}
			if n.Height == nil || *n.Height != []float64{70, 70, 80, 90}[i] || n.X != x || n.MediaRef == nil || n.MediaRef.AssetID != asset {
				t.Fatalf("history member %d at step %d: x=%v height=%v", found, i, n.X, n.Height)
			}
			found++
		}
		if found != len(media) {
			t.Fatalf("incomplete media at %d", i)
		}
	}
	tx := db.Begin()
	defer tx.Rollback()
	write := tx.Exec(`UPDATE canvas.collab_version SET document_json=jsonb_set(document_json,'{sizes,0,before,height}','91'::jsonb) WHERE document_id=? AND commit_seq=?`, doc.ID, canvas.MaxPositionTail+1)
	if write.Error != nil || write.RowsAffected != 1 {
		t.Fatal("failed to corrupt fit history")
	}
	broken := canvas.NewYjsService(canvasStore(tx), canvasfixture.RuntimeClient(t))
	if _, e := broken.Version(ctx, actor, doc.ID, versions[0].ID); !operationRejected(e, "version_unavailable") {
		t.Fatalf("damaged size history: %v", e)
	}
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

type pausedInitialization struct {
	canvas.YjsRuntime
	calls   atomic.Int32
	started chan struct{}
	resume  chan struct{}
}

func (r *pausedInitialization) Initialize(ctx context.Context, state canvas.YjsState) (canvas.YjsCandidate, error) {
	if r.calls.Add(1) == 1 {
		close(r.started)
	}
	select {
	case <-ctx.Done():
		return canvas.YjsCandidate{}, ctx.Err()
	case <-r.resume:
		return r.YjsRuntime.Initialize(ctx, state)
	}
}

func TestYjsFirstJoinDoesNotDuplicateConversionOrShareAPrincipal(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "First join"})
	if err != nil {
		t.Fatal(err)
	}
	runtime := &pausedInitialization{YjsRuntime: canvasfixture.RuntimeClient(t), started: make(chan struct{}), resume: make(chan struct{})}
	service := canvas.NewYjsService(store, runtime)
	revision := canvas.Revision(doc.Revision)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	first := make(chan error, 1)
	go func() {
		_, err := service.Initialize(ctx, actor, doc.ID, revision)
		first <- err
	}()
	select {
	case <-runtime.started:
	case err := <-first:
		t.Fatalf("no initialization: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	wait, stop := context.WithTimeout(ctx, 80*time.Millisecond)
	defer stop()
	if _, err := service.Initialize(wait, actor, doc.ID, revision); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("canceled second join: %v", err)
	}
	close(runtime.resume)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	other := actor
	other.ScopeID, other.OrgID = uuid.New(), uuid.New()
	if state, err := service.Initialize(ctx, other, doc.ID, revision); err == nil || len(state.State) > 0 {
		t.Fatal("another scope received the first editor's checkpoint")
	}
	state, err := service.Initialize(ctx, actor, doc.ID, revision)
	if err != nil || len(state.State) == 0 || runtime.calls.Load() != 1 {
		t.Fatalf("authorized reopen: calls=%d err=%v", runtime.calls.Load(), err)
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
