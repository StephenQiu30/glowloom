package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestEvidenceUsesMediaAndTaskOwnerStores(t *testing.T) {
	root := filepath.Join(serviceLayoutRoot(t), "internal", "creation", "evidence", "adapter", "postgres")
	files, err := filepath.Glob(filepath.Join(root, "*.go"))
	if err != nil || len(files) == 0 {
		t.Fatalf("locate Evidence PostgreSQL adapters: %v", err)
	}
	tableRef := regexp.MustCompile(`(?i)\b(media\.(library_item|library)|infra\.task_work)\b`)
	for _, path := range files {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range file.Imports {
			if strings.Contains(imp.Path.Value, "/internal/media/adapter/") {
				t.Errorf("%s: bind the Media owner through the Evidence port", positions.Position(imp.Pos()))
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			if value, ok := node.(*ast.BasicLit); ok && value.Kind == token.STRING {
				text, _ := strconv.Unquote(value.Value)
				if table := tableRef.FindString(text); table != "" {
					t.Errorf("%s: obtain %s from its owner store", positions.Position(value.Pos()), table)
				}
			}
			return true
		})
	}
}
