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

func TestGatewayEditorComposesPromptAccessFromOwner(t *testing.T) {
	// Gateway still adapts legacy storyboard sources and media signing.
	operationWiring := map[string]string{
		"storyboard_quote.go": "ProvideQuoteSourceReader",
		"media_inputs.go":     "NewProjectMediaSigner",
	}
	files, err := filepath.Glob(filepath.Join(serviceLayoutRoot(t), "internal/app/aigateway", "*.go"))
	if err != nil || len(files) == 0 {
		t.Fatalf("locate gateway wiring: %v", err)
	}
	for _, path := range files {
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, spec := range file.Imports {
			pkg, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasSuffix(pkg, "/internal/app/operation") {
				continue
			}
			allowed := operationWiring[filepath.Base(path)]
			if allowed == "" {
				t.Errorf("%s: gateway editor must obtain Prompt access from Prompt wiring", positions.Position(spec.Pos()))
				continue
			}
			alias := "operation"
			if spec.Name != nil {
				alias = spec.Name.Name
			}
			if alias == "." || alias == "_" {
				t.Errorf("%s: Operation wiring requires an explicit package qualifier", positions.Position(spec.Pos()))
				continue
			}
			ast.Inspect(file, func(node ast.Node) bool {
				sel, ok := node.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				pkg, ok := sel.X.(*ast.Ident)
				if ok && pkg.Name == alias && sel.Sel.Name != allowed {
					t.Errorf("%s: use of Operation wiring is limited to %s", positions.Position(sel.Pos()), allowed)
				}
				return true
			})
		}
	}
}
