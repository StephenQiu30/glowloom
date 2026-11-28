package boundaries_test

import (
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

func TestMediaAdaptersDoNotImportWorkspaceApplication(t *testing.T) {
	for _, adapter := range []string{"postgres", "objectstorage"} {
		pattern := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter", adapter, "*.go")
		files, err := filepath.Glob(pattern)
		if err != nil || len(files) == 0 {
			t.Fatalf("locate Media %s adapter: %v", adapter, err)
		}
		for _, path := range files {
			file, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ImportsOnly)
			if err != nil {
				t.Fatal(err)
			}
			for _, imported := range file.Imports {
				if strings.Contains(imported.Path.Value, "/creation/workspace/application") {
					t.Errorf("%s: Media adapters must expose their own contracts: %s", filepath.Base(path), imported.Path.Value)
				}
			}
		}
	}
}
