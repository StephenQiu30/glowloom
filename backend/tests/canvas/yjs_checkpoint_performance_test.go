package canvas_test

import (
	"bytes"
	"encoding/json"
	"os/exec"
	"reflect"
	"slices"
	"testing"

	"github.com/google/uuid"
	"gorm.io/gorm"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func verifyPerformanceReplay(t *testing.T, db *gorm.DB, service *canvas.YjsService, actor identity.Principal, initial canvas.YjsState, updates []canvas.YjsUpdate) json.RawMessage {
	t.Helper()
	var versions []struct {
		Seq          canvas.Revision `json:"seq"`
		GraphHash    string          `json:"graphHash"`
		State        []byte          `json:"state"`
		DocumentJSON []byte          `json:"-"`
	}
	if err := db.Raw(`SELECT v.commit_seq AS seq,v.graph_hash,c.state,v.document_json
FROM canvas.collab_version v JOIN canvas.collab_checkpoint c ON c.document_id=v.document_id AND c.id=v.state_id
WHERE v.document_id=? AND v.epoch=? ORDER BY v.commit_seq`, initial.DocumentID, initial.Epoch).Scan(&versions).Error; err != nil {
		t.Fatal(err)
	}
	head, err := service.Head(t.Context(), actor, initial.DocumentID)
	if err != nil {
		t.Fatal(err)
	}
	tail, err := service.Deltas(t.Context(), actor, initial.DocumentID, canvas.YjsDeltaRange{Epoch: initial.Epoch, FromSeq: initial.CommitSeq, FromRevision: initial.Document.Revision, Head: head})
	if err != nil || len(tail) != len(updates) || len(versions) != len(updates)+1 {
		t.Fatalf("incomplete stored history: %d versions, %d updates: %v", len(versions), len(tail), err)
	}
	projected := initial.Document
	var fullBytes, sparseBytes int
	const interval = 8
	for i, version := range versions {
		fullBytes += len(version.State) + len(version.DocumentJSON)
		if i%interval == 0 {
			sparseBytes += len(version.State) + len(version.DocumentJSON)
		}
		if i > 0 {
			delta := tail[i-1]
			receipt, err := service.Resolve(t.Context(), actor, initial.DocumentID, updates[i-1])
			if err != nil || receipt == nil || receipt.Status != canvas.YjsReceiptStatusAccepted ||
				receipt.PayloadHash != updates[i-1].PayloadHash || receipt.CommitSeq != version.Seq ||
				delta.GraphHash != version.GraphHash || receipt.GraphHash != version.GraphHash ||
				!bytes.Equal(delta.Update, receipt.Update) {
				t.Fatalf("historical receipt fingerprint differs at sequence %d: %v", version.Seq, err)
			}
			nodes := replayProjection(projected.Nodes, delta.Document.Nodes, delta.RemovedNodes, func(n canvas.NodeDTO) uuid.UUID { return n.ID })
			edges := replayProjection(projected.Edges, delta.Document.Edges, delta.RemovedEdges, func(e domain.Edge) uuid.UUID { return e.ID })
			projected = delta.Document
			projected.Nodes, projected.Edges = nodes, edges
			patch, err := json.Marshal(delta.YjsProjectionDelta)
			if err != nil {
				t.Fatal(err)
			}
			sparseBytes += len(delta.Update) + len(patch)
		}
		var document domain.Document
		if err := json.Unmarshal(version.DocumentJSON, &document); err != nil {
			t.Fatal(err)
		}
		expected := canvas.Snapshot(document)
		expected.Permissions = projected.Permissions
		expected.Edges = append([]domain.Edge{}, expected.Edges...)
		projected.Edges = append([]domain.Edge{}, projected.Edges...)
		if !reflect.DeepEqual(projected, expected) {
			t.Fatalf("historical database projection differs at sequence %d", version.Seq)
		}
	}
	payload, err := json.Marshal(map[string]any{"interval": interval, "versions": versions, "tail": tail,
		"fullLogicalBytes": fullBytes, "sparseLogicalBytes": sparseBytes})
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(t.Context(), "node", "../../../canvas/tests/checkpoint-performance-fixture.mjs")
	command.Stdin = bytes.NewReader(payload)
	output, err := command.CombinedOutput()
	if err != nil || !json.Valid(output) {
		t.Fatalf("checkpoint replay: %v: %s", err, output)
	}
	return output
}

func replayProjection[T any](items, changed []T, removed []uuid.UUID, id func(T) uuid.UUID) []T {
	result := make(map[uuid.UUID]T, len(items))
	for _, item := range items {
		result[id(item)] = item
	}
	for _, key := range removed {
		delete(result, key)
	}
	for _, item := range changed {
		result[id(item)] = item
	}
	ids := make([]uuid.UUID, 0, len(result))
	for key := range result {
		ids = append(ids, key)
	}
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return bytes.Compare(a[:], b[:]) })
	projection := make([]T, 0, len(ids))
	for _, key := range ids {
		projection = append(projection, result[key])
	}
	return projection
}
