package canvas_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func dragProjection(t testing.TB, size int) (domain.Document, canvas.DocumentDTO) {
	t.Helper()
	doc := domain.Document{ID: uuid.New(), ProjectID: uuid.New(), Name: "Move", SchemaVersion: 1, Revision: 1}
	for i := range size {
		n := resourceNode("text")
		n.ZIndex = int32(i)
		doc.Nodes = append(doc.Nodes, n)
	}
	for k := 1; k <= 2; k++ {
		for i, n := range doc.Nodes {
			doc.Edges = append(doc.Edges, domain.Edge{
				ID: uuid.New(), EdgeType: "annotation",
				SourceNodeID: n.ID, TargetNodeID: doc.Nodes[(i+k)%size].ID,
			})
		}
	}
	raw, err := json.Marshal(canvas.Snapshot(doc))
	if err != nil {
		t.Fatal(err)
	}
	var remote canvas.DocumentDTO
	if err := json.Unmarshal(raw, &remote); err != nil {
		t.Fatal(err)
	}
	remote.Nodes[0].X += 572
	remote.Nodes[0].Y += 142
	return doc, remote
}

func TestYjsDragPreservesUnchangedFieldsAndRejectsHiddenEdits(t *testing.T) {
	before, remote := dragProjection(t, 5)
	plan, err := canvas.EvaluateYjsProjection(before, remote)
	ops := plan.Operations
	if err != nil || len(ops) != 1 {
		t.Fatalf("move operations=%d err=%v", len(ops), err)
	}
	out, err := domain.ApplyOperations(before, ops)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(plan.Outcome, out) {
		t.Fatal("projection changed the validated operation outcome")
	}
	if out.Document.Nodes[0].X != 572 || out.Document.Nodes[0].Y != 142 || !reflect.DeepEqual(out.Document.Edges, before.Edges) {
		t.Fatal("move did not preserve the graph")
	}
	effects := domain.DocumentEffects(before, out.Document)
	if len(effects) != 2 || effects[0].ID != before.Nodes[0].ID || effects[1].ID != before.Nodes[0].ID {
		t.Fatalf("unexpected effects: %+v", effects)
	}
	restored, err := domain.RewindEffects(out.Document, effects)
	if err != nil {
		t.Fatal(err)
	}
	// Rewinding decodes JSON. Compare the complete wire projection so
	// transient fields of the decoded configuration stay private.
	got, err := json.Marshal(canvas.Snapshot(restored))
	if err != nil {
		t.Fatal(err)
	}
	want, err := json.Marshal(canvas.Snapshot(before))
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("rewind did not restore the original projection: %v", err)
	}
	remote.Nodes[1].NodeType = "image"
	if _, err := canvas.YjsProjectionOperations(before, remote); !errors.Is(err, domain.ErrUnsupportedCommand) {
		t.Fatalf("unrelated node type change was not rejected: %v", err)
	}
}

func TestYjsDragKeepsRichTextContentVersion(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "Drag"})
	if err != nil {
		t.Fatal(err)
	}
	node := resourceNode("text")
	_, err = canvasfixture.NewLegacySeeder(db, store).Submit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{
		ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: 1,
		Operations: []domain.Operation{{Type: "create_node", Node: &node}},
	})
	if err != nil {
		t.Fatal(err)
	}
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	state, err := service.Initialize(t.Context(), actor, doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	submit := func(update canvas.YjsUpdate) int64 {
		t.Helper()
		receipt, err := service.Submit(t.Context(), actor, doc.ID, update)
		if err != nil || receipt.Status != "accepted" {
			t.Fatalf("submit status=%s err=%v", receipt.Status, err)
		}
		state, err = service.Load(t.Context(), actor, doc.ID)
		if err != nil {
			t.Fatal(err)
		}
		return int64(state.Document.Nodes[0].ContentVersion)
	}
	version := submit(yjsEdit(t, state, node.ID, "甲", false))
	for _, x := range []int{572, 0} {
		update := guardedNodeUpdate(t, state, node.ID, uuid.New(), map[string]any{
			"nodeEdit": map[string]any{"position": map[string]int{"x": x, "y": 142}},
		})
		if got := submit(update); got != version || state.Document.Nodes[0].X != float64(x) {
			t.Fatalf("move x=%d persisted x=%v content version %d -> %d", x, state.Document.Nodes[0].X, version, got)
		}
	}
	if got := submit(yjsEdit(t, state, node.ID, "乙", false)); got != version+1 {
		t.Fatalf("editing rich text changed content version from %d to %d", version, got)
	}
}

func TestYjsDragDoesNotRewriteUnmovedNodesOrBindings(t *testing.T) {
	db := canvasDB(t, "GLOWLOOM_TEST_CANVAS_DB_DSN")
	actor, project := seedCanvasActor(t, db)
	store := canvasStore(db)
	doc, err := canvas.NewService(store).Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "Drag rows"})
	if err != nil {
		t.Fatal(err)
	}
	source, target := resourceNode("text"), resourceNode("text")
	source.Config.Text, target.Config.Text = ptr("source"), ptr("target")
	edge := domain.Edge{
		ID: uuid.New(), EdgeType: "annotation", SourceNodeID: source.ID, TargetNodeID: target.ID,
		Binding: json.RawMessage(`{"schemaVersion":1,"fromPortId":"text","toPortId":"prompt","purpose":"PROMPT","order":0,"binding":{"kind":"NODE_VALUE"}}`),
	}
	seed, err := canvasfixture.NewLegacySeeder(db, store).Submit(t.Context(), actor, doc.ID, uuid.NewString(), canvasfixture.EditInput{
		ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: 1,
		Operations: []domain.Operation{{Type: "create_node", Node: &source}, {Type: "create_node", Node: &target}, {Type: "connect", Edge: &edge}},
	})
	if err != nil || seed.Status != "accepted" {
		t.Fatal(seed, err)
	}
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	state, err := service.Initialize(t.Context(), actor, doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	submit := func(update canvas.YjsUpdate) {
		t.Helper()
		receipt, err := service.Submit(t.Context(), actor, doc.ID, update)
		if err != nil || receipt.Status != "accepted" {
			t.Fatalf("submit: %+v %v", receipt, err)
		}
		state, err = service.Load(t.Context(), actor, doc.ID)
		if err != nil {
			t.Fatal(err)
		}
	}
	// PostgreSQL returns JSONB with spaces in both rich text and bindings.
	// xmin detects a redundant UPDATE even if the values still compare equal.
	type versions struct{ Source, Target, Edge string }
	rows := func() (v versions) {
		t.Helper()
		if err := db.Raw(`SELECT s.xmin::text AS source, t.xmin::text AS target, e.xmin::text AS edge
			FROM canvas.node s, canvas.node t, canvas.edge e
			WHERE s.id=? AND t.id=? AND e.id=? AND NOT (s.is_delete OR t.is_delete OR e.is_delete)`, source.ID, target.ID, edge.ID).Scan(&v).Error; err != nil || v.Source == "" {
			t.Fatalf("read row versions: %+v %v", v, err)
		}
		return v
	}
	submit(yjsEdit(t, state, target.ID, "甲", false))
	before := rows()
	submit(guardedNodeUpdate(t, state, source.ID, uuid.New(), map[string]any{"nodeEdit": map[string]any{"position": map[string]int{"x": 572, "y": 142}}}))
	after := rows()
	if after.Source == before.Source || after.Target != before.Target || after.Edge != before.Edge {
		t.Fatalf("one move should only write the source node: before=%+v after=%+v", before, after)
	}
	submit(yjsEdit(t, state, target.ID, "乙", false))
	if updated := rows(); updated.Source != after.Source || updated.Target == after.Target || updated.Edge != after.Edge {
		t.Fatalf("text edit should only write the target: before=%+v after=%+v", after, updated)
	}
}

func BenchmarkYjsDragProjection(b *testing.B) {
	doc, remote := dragProjection(b, 2000)
	b.ReportAllocs()
	for b.Loop() {
		ops, err := canvas.YjsProjectionOperations(doc, remote)
		if err != nil || len(ops) != 1 {
			b.Fatalf("move operations=%d err=%v", len(ops), err)
		}
	}
}

func TestYjsPositionPolicyMatchesFullProjection(t *testing.T) {
	doc, remote := dragProjection(t, 6)
	full, err := canvas.EvaluateYjsProjection(doc, remote)
	if err != nil {
		t.Fatal(err)
	}
	partial := doc
	partial.Nodes = doc.Nodes[:1]
	partial.Edges = nil
	move := domain.PositionChange{ID: doc.Nodes[0].ID, After: domain.Coordinates{X: 572, Y: 142}}
	_, out, err := domain.ApplyPositions(partial, []domain.PositionChange{move})
	if err != nil || !reflect.DeepEqual(full.Outcome.Effects, out.Effects) || !reflect.DeepEqual(full.Outcome.Changes, out.Changes) {
		t.Fatalf("position rules diverged: %v %+v %+v", err, out.Changes, full.Outcome.Changes)
	}
	for _, bad := range []domain.PositionChange{{ID: move.ID, After: domain.Coordinates{Y: 1e7}}, {ID: uuid.New(), After: move.After}, {ID: move.ID, Before: move.After, After: move.After}} {
		if _, _, err := domain.ApplyPositions(partial, []domain.PositionChange{bad}); err == nil {
			t.Fatal("invalid position accepted")
		}
	}
	partial.Nodes[0].LastOperationID = ptr(uuid.New())
	if _, _, err := domain.ApplyPositions(partial, []domain.PositionChange{move}); err == nil {
		t.Fatal("protected move accepted")
	}
}
