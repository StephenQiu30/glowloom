package script_test

import (
	"slices"
	"testing"
)

func TestScriptSchemaPGFullDDLAndRuntimeColumnACL(t *testing.T) {
	_, database := scriptTestDB(t)
	immutableTables := []string{"script_source", "script_version", "version_source", "split_set", "episode_structure", "scene", "dialogue_line", "action_line", "split_confirmation", "command", "command_result", "object_intent", "review_command", "request", "source_control", "copy_snapshot", "copy_object_intent", "copy_receipt", "import_job", "import_file", "import_attempt", "import_file_result", "import_publication", "import_command", "scene_review", "scene_occurrence", "episode_analysis"}
	expected := append(slices.Clone(immutableTables), "command_state", "copy_object_state", "episode", "import_state", "object_state", "project_state", "version_head")
	slices.Sort(expected)
	var tables []string
	if err := database.Raw(`SELECT table_name FROM information_schema.tables WHERE table_schema='script' AND table_type='BASE TABLE'`).Scan(&tables).Error; err != nil {
		t.Fatal(err)
	}
	slices.Sort(tables)
	if !slices.Equal(tables, expected) {
		t.Fatalf("script tables: got %v, want %v", tables, expected)
	}
	for _, table := range immutableTables {
		var insert, update, deleteAllowed bool
		if err := database.Raw(`SELECT has_table_privilege('glowloom_app',?,'INSERT'),has_table_privilege('glowloom_app',?,'UPDATE'),has_table_privilege('glowloom_app',?,'DELETE')`, "script."+table, "script."+table, "script."+table).Row().Scan(&insert, &update, &deleteAllowed); err != nil || !insert || update || deleteAllowed {
			t.Fatal("immutable runtime ACL", table, insert, update, deleteAllowed, err)
		}
	}
	for _, column := range []string{"revision", "status", "cancellation_requested", "reconciliation_requested", "needs_reconciliation", "io_owner_id", "io_state"} {
		var allowed bool
		if err := database.Raw(`SELECT has_column_privilege('glowloom_app','script.import_state',?,'UPDATE')`, column).Scan(&allowed).Error; err != nil || !allowed {
			t.Fatal("own state column denied", column, allowed, err)
		}
	}
	var immutable bool
	if err := database.Raw(`SELECT has_column_privilege('glowloom_app','script.import_state','job_id','UPDATE')`).Scan(&immutable).Error; err != nil || immutable {
		t.Fatal("worker may rebind job identity", immutable, err)
	}
}
