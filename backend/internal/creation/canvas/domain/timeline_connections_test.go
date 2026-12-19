package domain

import (
	"testing"

	"github.com/google/uuid"
)

func TestTimelineRelationsSeparateEditorBindingsFromClipAnnotations(t *testing.T) {
	source, target := uuid.New(), uuid.New()
	annotation := Edge{SourceNodeID: source, TargetNodeID: target}
	bound := annotation
	bound.Binding = []byte(`{"kind":"NODE_VALUE"}`)
	doc := func(edge Edge, clips ...TimelineClip) Document {
		return Document{
			Nodes: []Node{{ID: source}, {ID: target, Config: NodeConfig{Timeline: &TimelineConfig{Clips: clips}}}},
			Edges: []Edge{edge},
		}
	}
	clip := TimelineClip{NodeID: &source}
	if !validTimelineRelations(doc(bound)) || validTimelineRelations(doc(annotation)) || !validTimelineRelations(doc(annotation, clip)) {
		t.Fatal("only an unbound timeline annotation must refer to a live clip")
	}
	before := doc(annotation, clip)
	if validateTimelineRelationChanges(before, doc(bound, clip)) == nil {
		t.Fatal("an editor binding cannot preserve a detached timeline annotation")
	}
	if err := validateTimelineRelationChanges(before, doc(bound)); err != nil {
		t.Fatalf("detaching the clip and its annotation together failed: %v", err)
	}
}

func BenchmarkTimelineRelationsBoundEdges(b *testing.B) {
	doc := Document{Nodes: make([]Node, 2000), Edges: make([]Edge, 4000)}
	for i := range doc.Nodes {
		doc.Nodes[i].ID = uuid.New()
	}
	for i := range doc.Edges {
		doc.Edges[i] = Edge{
			SourceNodeID: doc.Nodes[i%2000].ID,
			TargetNodeID: doc.Nodes[(i+1+i/2000)%2000].ID,
			Binding:      []byte(`{"kind":"NODE_VALUE"}`),
		}
	}
	for b.Loop() {
		if !validTimelineRelations(doc) || validateTimelineRelationChanges(doc, doc) != nil {
			b.Fatal("editor bindings were misclassified as timeline annotations")
		}
	}
}

func TestTimelineRelationsCountOnlyNewNativeInputsPerTarget(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	doc := Document{Nodes: []Node{
		{ID: a, Config: NodeConfig{Timeline: &TimelineConfig{}}},
		{ID: b, Config: NodeConfig{Timeline: &TimelineConfig{}}},
	}}
	for _, target := range []uuid.UUID{a, b} {
		for range 50 {
			doc.Edges = append(doc.Edges, Edge{SourceNodeID: uuid.New(), TargetNodeID: target})
		}
	}
	extra := Edge{SourceNodeID: uuid.New(), TargetNodeID: a}
	doc.Edges = append(doc.Edges, extra)
	if validateTimelineRelationChanges(Document{}, doc) == nil {
		t.Fatal("the 51st native annotation must fail")
	}
	before := Document{Edges: []Edge{extra}}
	if err := validateTimelineRelationChanges(before, doc); err != nil {
		t.Fatalf("existing annotation counted as new: %v", err)
	}
	before.Edges[0].Binding = []byte(`{"kind":"NODE_VALUE"}`)
	if validateTimelineRelationChanges(before, doc) == nil {
		t.Fatal("an editor binding cannot exempt the 51st annotation")
	}
}

func TestTimelineRelationsCheckEachTargetAndIgnoreRemovedTimelines(t *testing.T) {
	source, a, b := uuid.New(), uuid.New(), uuid.New()
	cfg := NodeConfig{Timeline: &TimelineConfig{Clips: []TimelineClip{{NodeID: &source}}}}
	left := Edge{SourceNodeID: source, TargetNodeID: a}
	right := Edge{SourceNodeID: source, TargetNodeID: b}
	before := Document{Nodes: []Node{{ID: a, Config: cfg}, {ID: b, Config: cfg}}, Edges: []Edge{left, right}}
	after := Document{Nodes: before.Nodes, Edges: []Edge{right}}
	if validateTimelineRelationChanges(before, after) == nil {
		t.Fatal("the retained second target masked a missing first annotation")
	}
	after.Nodes = after.Nodes[1:]
	if err := validateTimelineRelationChanges(before, after); err != nil {
		t.Fatalf("removing a timeline and its annotation together failed: %v", err)
	}
}
