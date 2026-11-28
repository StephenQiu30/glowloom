package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"testing"
)

// The preparation functions compile drafts. Quote orchestration and storage only use the result.
func TestEditorQuoteCompilesOnlyDuringPreparation(t *testing.T) {
	for _, target := range []struct {
		file string
		name string
		want int
	}{
		{"internal/app/aigateway/creation_input.go", "quoteInput", 1},
		{"internal/app/aigateway/creation_store.go", "Quote", 0},
		{"internal/execution/operation/adapter/postgres/create_free_quote.go", "CreateFreeQuote", 0},
		{"internal/execution/operation/adapter/postgres/editor_submission.go", "compileEditorInput", 1},
		{"internal/execution/operation/adapter/postgres/editor_submission.go", "recordEditorSubmission", 0},
	} {
		t.Run(target.name, func(t *testing.T) {
			positions := token.NewFileSet()
			file, err := parser.ParseFile(positions, filepath.Join(serviceLayoutRoot(t), target.file), nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, decl := range file.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok || fn.Name.Name != target.name {
					continue
				}
				var compileCalls []token.Position
				ast.Inspect(fn.Body, func(node ast.Node) bool {
					call, ok := node.(*ast.CallExpr)
					if !ok {
						return true
					}
					if method, ok := call.Fun.(*ast.SelectorExpr); ok && method.Sel.Name == "Compile" {
						compileCalls = append(compileCalls, positions.Position(node.Pos()))
					}
					return true
				})
				if len(compileCalls) != target.want {
					t.Errorf("%s: found %d compile calls at %v, want %d", positions.Position(fn.Pos()), len(compileCalls), compileCalls, target.want)
				}
				return
			}
			t.Fatalf("quote persistence entry %q not found", target.name)
		})
	}
}
