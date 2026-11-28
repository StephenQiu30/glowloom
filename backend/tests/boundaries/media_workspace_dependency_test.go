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

func TestSubjectCatalogueUsesWorkspaceProjectScope(t *testing.T) {
	assertUsesWorkspaceProjectAuthority(t, filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go"))
}

func TestMediaToolUsesWorkspaceProjectAuthority(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join(serviceLayoutRoot(t), "internal/media/mediatool/adapter/postgres/*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Media Tool PostgreSQL adapter: %v", err)
	}
	for _, path := range paths {
		assertUsesWorkspaceProjectAuthority(t, path)
	}
}

func assertUsesWorkspaceProjectAuthority(t *testing.T, path string) {
	t.Helper()
	positions := token.NewFileSet()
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
		if strings.Contains(strings.ToLower(strings.ReplaceAll(value, `"`, "")), "workspace.project") {
			t.Errorf("%s: project access must use the injected Workspace authority", positions.Position(literal.Pos()))
		}
		return true
	})
}
