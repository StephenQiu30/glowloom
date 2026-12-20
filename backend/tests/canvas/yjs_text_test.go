package canvas_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func TestYjsTextAndMovesShareVerifiedHistory(t *testing.T) {
	ctx := t.Context()
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	p := &pausedPositionStore{Store: canvasStore(db)}
	doc, err := canvas.NewService(p).Create(ctx, actor, project, uuid.NewString(), canvas.CreateInput{Name: "Text edits"})
	if err != nil {
		t.Fatal(err)
	}
	node := seedPerformanceNodes(t, db, p.Store, actor, doc.ID, 10)
	service := canvas.NewYjsService(p, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, actor, doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	modes := make([]string, canvas.MaxPositionTail+2)
	for i := range modes {
		modes[i] = "drag"
	}
	modes[0], modes[1], modes[canvas.MaxPositionTail-1], modes[canvas.MaxPositionTail] = "prompt", "text", "text", "prompt"
	updates := offlineFixtureUpdates(t, initial, node, modes)
	reads := p.reads.Load()
	for i, u := range updates {
		u.Guard, u.RequireGuard = &canvas.YjsWriteGuard{BaseSeq: canvas.Revision(i)}, true
		got, e := service.Submit(ctx, actor, doc.ID, u)
		if e != nil || got.Status != "accepted" || got.CommitSeq != canvas.Revision(i+1) || got.ContentRevision != initial.Document.Revision+canvas.Revision(i+1) {
			t.Fatalf("edit %d (%s): status=%s code=%s err=%v", i, modes[i], got.Status, got.Code, e)
		}
		if p.reads.Load() != reads {
			t.Fatalf("edit %d (%s) reloaded a full snapshot", i, modes[i])
		}
		if modes[i] != "drag" {
			replay, e := service.Submit(ctx, actor, doc.ID, u)
			if e != nil || replay.CommitSeq != got.CommitSeq || replay.Status != got.Status || replay.GraphHash != got.GraphHash {
				t.Fatalf("replay %d: %v", i, e)
			}
		}
	}
	var rows int
	if err = db.Raw(`SELECT count(*) FROM canvas.collab_version WHERE document_id=? AND jsonb_exists(document_json,'texts')`, doc.ID).Scan(&rows).Error; err != nil || rows != 4 {
		t.Fatalf("text versions=%d: %v", rows, err)
	}
	if err = db.Raw(`SELECT count(*) FROM infra.outbox WHERE payload#>>'{data,object,id}'=? AND payload#>>'{data,action}'='canvas.saved' AND payload#>>'{data,after,node_count}'='10'`, doc.ID.String()).Scan(&rows).Error; err != nil || rows != 2 {
		t.Fatalf("whole canvas audit count: %d %v", rows, err)
	}
	if err = db.Raw("SELECT count(*) FROM canvas.node_input WHERE node_id=?", node).Scan(&rows).Error; err != nil || rows != 2 {
		t.Fatalf("versioned inputs=%d: %v", rows, err)
	}
	reader := canvas.NewYjsService(p.Store, canvasfixture.RuntimeClient(t))
	current, e := reader.Load(ctx, actor, doc.ID)
	if e != nil || current.CommitSeq != canvas.Revision(len(modes)) {
		t.Fatalf("cold open: %v", e)
	}
	versions, e := reader.Versions(ctx, actor, doc.ID, 0)
	if e != nil || len(versions) < 4 {
		t.Fatalf("versions: %v", e)
	}
	lookup := func(dto canvas.DocumentDTO) canvas.NodeDTO {
		t.Helper()
		for _, n := range dto.Nodes {
			if n.ID == node {
				return n
			}
		}
		t.Fatal("missing text node")
		return canvas.NodeDTO{}
	}
	live := lookup(current.Document)
	if live.ContentVersion != 5 || live.InputRevision != 2 || live.X != float64(len(modes)-4) {
		t.Fatalf("persisted content=%d input=%d x=%f", live.ContentVersion, live.InputRevision, live.X)
	}
	for i, v := range versions[:4] {
		snapshot, e := reader.Version(ctx, actor, doc.ID, v.ID)
		if e != nil {
			t.Fatal(e)
		}
		n := lookup(snapshot)
		wantContent := []canvas.Revision{5, 5, 4, 3}[i]
		wantInput := []int64{2, 2, 1, 1}[i]
		if n.ContentVersion != wantContent || n.InputRevision != wantInput {
			t.Fatalf("version %d: content=%d input=%d", i, n.ContentVersion, n.InputRevision)
		}
		if i == 0 {
			a, _ := json.Marshal(n)
			b, _ := json.Marshal(live)
			if string(a) != string(b) {
				t.Fatalf("latest version differs from persisted content")
			}
		}
	}
	// Read the true history through a separate store. Corruption of either the
	// fold or its successor must fail closed. Each mutation is rolled back.
	runtime := canvasfixture.RuntimeClient(t)
	for _, fault := range []struct {
		name        string
		seq         int
		path        string
		replacement string
	}{
		{"stale content", canvas.MaxPositionTail + 1, "{texts,0,before_content}", "2"},
		{"stale input", canvas.MaxPositionTail + 1, "{texts,0,before_input}", "0"},
		{"missing node", canvas.MaxPositionTail + 1, "{texts,0,id}", `"00000000-0000-0000-0000-000000000000"`},
		{"non-advancing", canvas.MaxPositionTail + 1, "{texts,0,content}", "4"},
		{"embedded file", canvas.MaxPositionTail + 1, "{texts,0,config}", `{"editor":{"schema_version":1,"files":[{}]}}`},
		{"timeline", canvas.MaxPositionTail + 1, "{texts,0,config}", `{"timeline":{}}`},
		{"missing fold boundary", canvas.MaxPositionTail, "{folded}", "false"},
		{"premature fold", canvas.MaxPositionTail + 1, "{folded}", "true"},
	} {
		t.Run(fault.name, func(t *testing.T) {
			tx := db.Begin()
			defer tx.Rollback()
			row := tx.Exec(`UPDATE canvas.collab_version SET document_json=jsonb_set(document_json,?::text[],?::jsonb)
     WHERE document_id=? AND commit_seq=? AND document_json #> ?::text[] IS DISTINCT FROM ?::jsonb`, fault.path, fault.replacement, doc.ID, fault.seq, fault.path, fault.replacement)
			if row.Error != nil || row.RowsAffected != 1 {
				t.Fatalf("inject text history fault: %v, rows=%d", row.Error, row.RowsAffected)
			}
			broken := canvas.NewYjsService(canvasStore(tx), runtime)
			if _, readErr := broken.Version(ctx, actor, doc.ID, versions[0].ID); !operationRejected(readErr, "version_unavailable") {
				t.Fatalf("read corrupt history: %v", readErr)
			}
		})
	}
	t.Run("duplicate node in fold", func(t *testing.T) {
		tx := db.Begin()
		defer tx.Rollback()
		row := tx.Exec(`UPDATE canvas.collab_version SET document_json=jsonb_set(document_json,'{texts}',(document_json->'texts') || (document_json->'texts'))
 WHERE document_id=? AND commit_seq=?`, doc.ID, canvas.MaxPositionTail)
		if row.Error != nil || row.RowsAffected != 1 {
			t.Fatalf("duplicate text history fault: %v, rows=%d", row.Error, row.RowsAffected)
		}
		broken := canvas.NewYjsService(canvasStore(tx), runtime)
		if _, readErr := broken.Version(ctx, actor, doc.ID, versions[0].ID); !operationRejected(readErr, "version_unavailable") {
			t.Fatalf("read duplicate history: %v", readErr)
		}
	})

	command := canvas.YjsRestore{ID: uuid.New(), SessionID: uuid.New(), VersionID: versions[3].ID, Epoch: current.Epoch, CommitSeq: current.CommitSeq}
	if _, err = reader.RestoreVersion(ctx, actor, doc.ID, command); err != nil {
		t.Fatalf("restore mixed-history version: %v", err)
	}
	restored, err := reader.Load(ctx, actor, doc.ID)
	if err != nil || restored.Epoch == current.Epoch || lookup(restored.Document).X != live.X-1 {
		t.Fatalf("restore cold reopen: %v", err)
	}
}
