package db_test

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/tests/schemafixture"
)

func TestSchemaDoesNotScheduleRetiredRuntimeDDL(t *testing.T) {
	schema, err := schemafixture.Read(filepath.Join("..", "..", "db", "schema.sql"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(schema), "'maintenance.partitions'") {
		t.Fatal("canonical schema must not schedule runtime partition DDL")
	}
}

func TestBackendSQLHasCanonicalSchemaModulesAndPresetData(t *testing.T) {
	backend := filepath.Join("..", "..")
	database := filepath.Join(backend, "db")
	allowed := map[string]bool{
		filepath.Join(database, "data.sql"): false,
	}
	if _, err := schemafixture.Modules(filepath.Join(database, "schema.sql")); err != nil {
		t.Fatal(err)
	}
	for _, manifest := range []string{"schema.sql", "canvas.sql"} {
		files, err := schemafixture.Files(filepath.Join(database, manifest))
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			allowed[file] = false
		}
	}
	err := filepath.WalkDir(backend, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.EqualFold(filepath.Ext(path), ".sql") {
			return nil
		}
		if _, ok := allowed[path]; !ok {
			t.Errorf("unexpected SQL file %s; expected an initializer, a referenced schema module, or data.sql", path)
		} else {
			allowed[path] = entry.Type().IsRegular()
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for path, found := range allowed {
		if !found {
			t.Errorf("missing canonical SQL file: %s", path)
		}
	}
}
