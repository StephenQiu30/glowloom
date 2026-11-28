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
	assertNoTableReference(t, filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go"), "workspace.project")
}

func TestSubjectCatalogueUsesOperationOutputProjection(t *testing.T) {
	assertNoTableReference(t, filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go"), "operation.")
}

func TestMediaToolUsesWorkspaceProjectAuthority(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/media/mediatool/adapter/postgres", "workspace.project")
}

func TestCanvasOwnsSavedQuoteSourceSQL(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/execution/operation/adapter/postgres", "canvas.")
	assertNoPackageTableReferences(t, "internal/app/aigateway", "canvas.")
}

func assertNoPackageTableReferences(t *testing.T, directory, tablePrefix string) {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(serviceLayoutRoot(t), directory, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Go files in %s: %v", directory, err)
	}
	for _, path := range paths {
		assertNoTableReference(t, path, tablePrefix)
	}
}

func assertNoTableReference(t *testing.T, path, tablePrefix string) {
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
		if strings.Contains(strings.ToLower(strings.ReplaceAll(value, `"`, "")), tablePrefix) {
			t.Errorf("%s: table %q must be accessed through its owning module", positions.Position(literal.Pos()), tablePrefix)
		}
		return true
	})
}
