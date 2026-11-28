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
	path := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go")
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
			t.Errorf("%s: subject catalogue must receive candidate project scope from Workspace", positions.Position(literal.Pos()))
		}
		return true
	})
}
