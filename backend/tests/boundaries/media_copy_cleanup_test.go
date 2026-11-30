package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestMediaCopyCleanupUsesWorkspaceAuthority(t *testing.T) {
	files, err := filepath.Glob(filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/*.go"))
	if err != nil || len(files) == 0 {
		t.Fatalf("locate Media PostgreSQL adapter: %v", err)
	}
	positions := token.NewFileSet()
	for _, path := range files {
		file, err := parser.ParseFile(positions, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			literal, ok := node.(*ast.BasicLit)
			if !ok || literal.Kind != token.STRING {
				return true
			}
			value, err := strconv.Unquote(literal.Value)
			if err != nil {
				t.Fatal(err)
			}
			if filepath.Base(path) == "storage_empty_deployment.go" && value == "workspace.project_copy_job" {
				// The operator's empty-deployment inventory lists every business owner.
				return true
			}
			normalized := strings.ToLower(strings.ReplaceAll(value, `"`, ""))
			if strings.Contains(normalized, "workspace.project_copy_job") {
				t.Errorf("%s: copy job state must be checked by Workspace", positions.Position(literal.Pos()))
			}
			return true
		})
	}
}
