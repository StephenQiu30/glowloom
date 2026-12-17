package canvas

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

func TestParseCollaborationCommittedDocumentID(t *testing.T) {
	docID := uuid.New()
	aggID := uuid.New()
	keyID := uuid.New()

	payload, err := json.Marshal(map[string]any{
		"event_type": CollaborationCommittedTopic,
		"aggregate":  map[string]any{"type": "canvas_document", "id": aggID},
		"data":       map[string]any{"document_id": docID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := ParseCollaborationCommittedDocumentID([]byte(keyID.String()), payload); !ok || got != docID {
		t.Fatalf("expected data.document_id %s, got %s (ok=%v)", docID, got, ok)
	}

	aggOnly, err := json.Marshal(map[string]any{
		"aggregate": map[string]any{"id": aggID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := ParseCollaborationCommittedDocumentID(nil, aggOnly); !ok || got != aggID {
		t.Fatalf("expected aggregate.id %s, got %s (ok=%v)", aggID, got, ok)
	}

	if got, ok := ParseCollaborationCommittedDocumentID([]byte(keyID.String()), []byte("not-json")); !ok || got != keyID {
		t.Fatalf("expected key fallback %s, got %s (ok=%v)", keyID, got, ok)
	}

	if got, ok := ParseCollaborationCommittedDocumentID([]byte("invalid"), []byte("{}")); ok || got != uuid.Nil {
		t.Fatalf("expected invalid record to return false, got %s (ok=%v)", got, ok)
	}
}
