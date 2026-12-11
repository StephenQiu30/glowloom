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

func TestAgentGoalAndCostUseOwnerQueries(t *testing.T) {
	root := filepath.Join(serviceLayoutRoot(t), "internal", "agent", "adapter", "postgres")
	tables := regexp.MustCompile(`\b(canvas\.(document|node)|ai\.(agent_intent|call_cost|request))\b`)
	for _, name := range []string{"goals.go", "cost_projection.go"} {
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, filepath.Join(root, name), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range file.Imports {
			if strings.Contains(imp.Path.Value, "/internal/execution/gateway/adapter/") ||
				strings.Contains(imp.Path.Value, "/internal/creation/canvas/adapter/") {
				t.Errorf("%s: bind the owner in application composition", positions.Position(imp.Pos()))
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			if literal, ok := node.(*ast.BasicLit); ok && literal.Kind == token.STRING {
				value, _ := strconv.Unquote(literal.Value)
				if table := tables.FindString(value); table != "" {
					t.Errorf("%s: read %s through its owner", positions.Position(literal.Pos()), table)
				}
			}
			return true
		})
	}
}

func TestGatewayCommandCompositionUsesOwnerStores(t *testing.T) {
	root := filepath.Join(serviceLayoutRoot(t), "internal", "app", "aigateway")
	for _, name := range []string{"batch.go", "creation_store.go", "history.go"} {
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, filepath.Join(root, name), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			if selector, ok := call.Fun.(*ast.SelectorExpr); ok {
				switch selector.Sel.Name {
				case "Raw", "Exec", "Table", "Joins":
					t.Errorf("%s: call the Gateway store", positions.Position(selector.Pos()))
				}
			}
			return true
		})
	}
}
