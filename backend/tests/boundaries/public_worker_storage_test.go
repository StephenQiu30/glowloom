package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"testing"
)

func TestPublicAndWorkerUseOwnerStores(t *testing.T) {
	root := filepath.Join(serviceLayoutRoot(t), "internal", "app")
	for _, target := range []string{
		"canvas/canvas_live.go",
		"canvas/grant_project_authority.go",
		"canvas/information.go",
		"identityruntime/canvas_invitation.go",
		"aigateway/control.go",
		"aigateway/creation_query.go",
		"aigateway/delivery.go",
		"aigateway/delivery_recovery.go",
		"aigateway/evidence_policy.go",
		"aigateway/evidence_policy_mode.go",
		"aigateway/media_inputs.go",
		"aigateway/publication.go",
		"aigateway/voice_delivery.go",
	} {
		positions := token.NewFileSet()
		file, err := parser.ParseFile(positions, filepath.Join(root, target), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			selector, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			switch selector.Sel.Name {
			case "Raw", "Exec", "Table", "Joins":
				t.Errorf("%s: call the owning store instead of %s", positions.Position(selector.Pos()), selector.Sel.Name)
			}
			return true
		})
	}
}
