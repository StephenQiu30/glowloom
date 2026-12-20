package application

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func jsonObject(v any) map[string]any {
	body, _ := json.Marshal(v)
	var m map[string]any
	_ = json.Unmarshal(body, &m)
	return m
}
func jsonValue(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
func pickFields(m map[string]any, keys ...string) map[string]any {
	r := map[string]any{}
	for _, k := range keys {
		if v, ok := m[k]; ok {
			r[k] = v
		}
	}
	return r
}

// YjsProjectionOperations translates only the accepted editing surface. Applying
// the result must reconstruct every candidate field; unsupported changes fail closed.
func YjsProjectionOperations(before domain.Document, after DocumentDTO) ([]domain.Operation, error) {
	plan, err := EvaluateYjsProjection(before, after)
	return plan.Operations, err
}

// YjsProjection pairs a validated diff with its exact result on the locked
// document. An empty diff has no outcome to persist.
type YjsProjection struct {
	Operations []domain.Operation
	Outcome    domain.OperationOutcome
	// TotalNodes preserves the audit count for a projection over a locked subset.
	TotalNodes int
}

// EvaluateYjsProjection checks the reconstructed graph once, before persistence.
func EvaluateYjsProjection(before domain.Document, after DocumentDTO) (YjsProjection, error) {
	if after.ID != before.ID || after.ProjectID != before.ProjectID || after.SchemaVersion != SchemaVersion || after.OperationVersion != OperationVersion || after.Revision != Revision(before.Revision) {
		return YjsProjection{}, fmt.Errorf("invalid projection identity")
	}
	if after.Name == "" || strings.TrimSpace(after.Name) != after.Name || !utf8.ValidString(after.Name) || utf8.RuneCountInString(after.Name) > 128 || strings.ContainsRune(after.Name, 0) {
		return YjsProjection{}, domain.ErrInvalidCommand
	}
	previous := Snapshot(before)
	nodes := make(map[uuid.UUID]NodeDTO, len(previous.Nodes))
	next := make(map[uuid.UUID]struct{}, len(after.Nodes))
	edges := make(map[uuid.UUID]domain.Edge, len(before.Edges))
	nextEdges := make(map[uuid.UUID]struct{}, len(after.Edges))
	for _, n := range previous.Nodes {
		nodes[n.ID] = n
	}
	for _, n := range after.Nodes {
		if _, exists := next[n.ID]; exists {
			return YjsProjection{}, domain.ErrInvalidCommand
		}
		next[n.ID] = struct{}{}
	}
	for _, e := range before.Edges {
		edges[e.ID] = e
	}
	for _, e := range after.Edges {
		if _, exists := nextEdges[e.ID]; exists {
			return YjsProjection{}, domain.ErrInvalidCommand
		}
		nextEdges[e.ID] = struct{}{}
	}
	raw := []json.RawMessage{}
	add := func(op any) { raw = append(raw, jsonValue(op)) }
	for _, e := range before.Edges {
		if _, ok := nextEdges[e.ID]; !ok {
			_, source := next[e.SourceNodeID]
			_, target := next[e.TargetNodeID]
			if source && target {
				add(map[string]any{"type": "disconnect", "node_id": e.ID})
			}
		}
	}
	ordered := slices.Clone(after.Nodes)
	slices.SortStableFunc(ordered, func(a, b NodeDTO) int {
		if a.NodeType == domain.NodeTypeGroup && b.NodeType != domain.NodeTypeGroup {
			return -1
		}
		if a.NodeType != domain.NodeTypeGroup && b.NodeType == domain.NodeTypeGroup {
			return 1
		}
		return 0
	})
	for _, n := range ordered {
		old, exists := nodes[n.ID]
		if !exists {
			m := jsonObject(n)
			for _, key := range []string{"ref_type", "ref_id", "content_version", "input_revision", "last_operation_id"} {
				delete(m, key)
			}
			add(map[string]any{"type": "create_node", "node": m})
			continue
		}
		// A layout edit normally leaves every other node untouched. Only
		// materialize wire fields for nodes whose Go values actually differ.
		if reflect.DeepEqual(old, n) {
			continue
		}
		a, b := jsonObject(old), jsonObject(n)
		set := func(path []string, old, nextValue any, cas bool, present bool) {
			if reflect.DeepEqual(old, nextValue) {
				return
			}
			op := map[string]any{"type": "set", "node_id": n.ID, "path": path, "value": nextValue}
			if cas {
				op["expected_exists"] = present
				if present {
					op["expected"] = old
				}
			}
			add(op)
		}
		for _, key := range []string{"title", "z_index", "parent_id"} {
			set([]string{key}, a[key], b[key], false, true)
		}
		set([]string{"position"}, pickFields(a, "x", "y"), pickFields(b, "x", "y"), false, true)
		set([]string{"size"}, pickFields(a, "width", "height"), pickFields(b, "width", "height"), false, true)
		ac, _ := a["config"].(map[string]any)
		bc, _ := b["config"].(map[string]any)
		for _, key := range []string{"container", "cinema_kit"} {
			_, present := ac[key]
			set([]string{"config", key}, pickFields(ac, key), pickFields(bc, key), true, present)
		}
		for _, key := range []string{"subject", "draft", "generation", "batch_table", "timeline", "director", "storyboard"} {
			set([]string{"config", key}, pickFields(ac, key), pickFields(bc, key), true, true)
		}
		set([]string{"config", "collapsed"}, ac["collapsed"], bc["collapsed"], false, true)
		_, present := ac["editor"]
		set([]string{"config", "editor"}, ac["editor"], bc["editor"], true, present)
		set([]string{"config", "text_content"}, pickFields(ac, "text", "composer", "format", "format_version", "rich_text"), pickFields(bc, "text", "composer", "format", "format_version", "rich_text"), true, true)
		if !reflect.DeepEqual(old.MediaRef, n.MediaRef) {
			from, to := any(old.MediaRef), any(n.MediaRef)
			if old.MediaRef == nil {
				from = map[string]any{"empty": true}
			}
			if n.MediaRef == nil {
				to = map[string]any{"empty": true}
			}
			add(map[string]any{"type": "replace_media", "node_id": n.ID, "expected_media_ref": from, "new_media_ref": to})
		}
	}
	for _, e := range after.Edges {
		old, exists := edges[e.ID]
		if !exists {
			add(map[string]any{"type": "connect", "edge": e})
		} else if !equalEdgeProjection(old, e) {
			add(map[string]any{"type": "set_edge", "node_id": e.ID, "edge": e, "expected": old})
		}
	}
	removed := slices.Clone(previous.Nodes)
	slices.SortStableFunc(removed, func(a, b NodeDTO) int {
		if a.NodeType == domain.NodeTypeGroup && b.NodeType != domain.NodeTypeGroup {
			return 1
		}
		if a.NodeType != domain.NodeTypeGroup && b.NodeType == domain.NodeTypeGroup {
			return -1
		}
		return 0
	})
	for _, n := range removed {
		if _, exists := next[n.ID]; !exists {
			add(map[string]any{"type": "delete_node", "node_id": n.ID})
		}
	}
	if len(raw) == 0 {
		if !sameProjection(previous, after) {
			return YjsProjection{}, domain.ErrUnsupportedCommand
		}
		return YjsProjection{Operations: []domain.Operation{}}, nil
	}
	operations, err := decodeProjectionOperations(raw)
	if err != nil {
		return YjsProjection{}, err
	}
	applied, err := domain.ApplyOperations(before, operations)
	if err != nil {
		return YjsProjection{}, err
	}
	if !sameProjection(Snapshot(applied.Document), after) {
		return YjsProjection{}, domain.ErrUnsupportedCommand
	}
	return YjsProjection{Operations: operations, Outcome: applied}, nil
}
func sameProjection(a, b DocumentDTO) bool {
	if len(a.Nodes) != len(b.Nodes) || len(a.Edges) != len(b.Edges) {
		return false
	}
	nodes := make(map[uuid.UUID]NodeDTO, len(a.Nodes))
	for _, n := range a.Nodes {
		nodes[n.ID] = n
	}
	for _, n := range b.Nodes {
		old, ok := nodes[n.ID]
		if !ok || !equalNodeProjection(old, n) {
			return false
		}
	}
	edges := make(map[uuid.UUID]domain.Edge, len(a.Edges))
	for _, e := range a.Edges {
		edges[e.ID] = e
	}
	for _, e := range b.Edges {
		old, ok := edges[e.ID]
		if !ok || !equalEdgeProjection(old, e) {
			return false
		}
	}
	return true
}

func equalEdgeProjection(a, b domain.Edge) bool {
	// PostgreSQL JSONB and the runtime may order the same binding differently.
	return reflect.DeepEqual(a, b) || reflect.DeepEqual(jsonObject(a), jsonObject(b))
}

// Input/content versions are derived by the accepting transaction. The runtime
// retains the baseline versions, never chooses their next values.
func equalNodeProjection(a, b NodeDTO) bool {
	a.InputRevision = b.InputRevision
	a.ContentVersion = b.ContentVersion
	return reflect.DeepEqual(a, b) || reflect.DeepEqual(jsonObject(a), jsonObject(b))
}
