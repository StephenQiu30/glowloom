package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"regexp"
	"strconv"
	"testing"
)

func TestAgentCreationUsesOwnerStores(t *testing.T) {
	qualifiedTable := regexp.MustCompile(`(?i)\b(ai|agent_business|bible|canvas|media|script|workspace)\.[a-z_]+\b`)
	root := filepath.Join(serviceLayoutRoot(t), "internal", "app", "agent")
	for _, name := range []string{
		"batch_creation.go", "canvas_access.go", "canvas_drafts.go", "canvas_mcp.go", "canvas_mcp_independent.go",
		"creation.go", "episode_production.go", "episode_timeline.go", "gateway_tools.go", "generation_reminders.go",
		"goal_completion.go", "scene_timeline.go", "shot_delivery.go", "snapshot.go",
	} {
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, filepath.Join(root, name), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok || len(call.Args) == 0 {
				return true
			}
			selector, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			switch selector.Sel.Name {
			case "Raw", "Exec", "Table", "Joins":
				arg, ok := call.Args[0].(*ast.BasicLit)
				if ok && arg.Kind == token.STRING {
					query, _ := strconv.Unquote(arg.Value)
					if table := qualifiedTable.FindString(query); table != "" {
						t.Errorf("%s: access %s through the owning module", positions.Position(arg.Pos()), table)
					}
				}
			}
			return true
		})
	}
}
