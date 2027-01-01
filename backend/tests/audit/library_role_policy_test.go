package audit_test

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	auditapp "github.com/StephenQiu30/glowloom-server/backend/internal/audit/application"
)

func TestLibraryRoleRecordedPolicy(t *testing.T) {
	parser := auditapp.NewRecordedActionParser()
	project, character := uuid.NewString(), uuid.NewString()
	for _, command := range []struct{ kind, action string }{
		{"character", "library_role_create"}, {"character", "library_role_open"}, {"character", "library_role_delete"},
		{"character", "library_asset_open"}, {"location", "library_asset_open"}, {"prop", "library_asset_open"},
	} {
		action := "bible." + command.kind + "_" + command.action
		t.Run(action, func(t *testing.T) {
			after := map[string]any{"revision": 2, "project_revision": 3, "version_id": uuid.NewString(), "content_sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
			record := auditRecord(t, uuid.NewString(), uuid.NewString(), project, uuid.NewString(), time.Now().UTC(), after)
			var body map[string]any
			if err := json.Unmarshal(record.Value, &body); err != nil {
				t.Fatal(err)
			}
			data := body["data"].(map[string]any)
			data["action"] = action
			data["after"] = after
			data["before"] = nil
			data["object"] = map[string]any{"type": command.kind, "id": character}
			data["request_id"] = uuid.NewString()
			record.Value, _ = json.Marshal(body)
			parsed, err := parser.Parse(record)
			if err != nil || parsed.Action != action || parsed.ObjectID != character {
				t.Fatal("durable role summary rejected", err)
			}
			for _, field := range []string{"object_key", "prompt"} {
				after[field] = "private implementation value"
				record.Value, _ = json.Marshal(body)
				if _, err := parser.Parse(record); !errors.Is(err, auditapp.ErrInvalidEvent) {
					t.Fatal("private role field accepted", field, err)
				}
				delete(after, field)
			}
		})
	}
}
