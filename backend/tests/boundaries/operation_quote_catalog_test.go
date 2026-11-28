package boundaries_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestOperationQuotesUseCatalogSelection(t *testing.T) {
	// Operation still checks exact evidence from a frozen price, route or trial.
	frozenReads := map[string][]string{
		"ReadCurrentQuoteCatalog": {"where ready.version_id=b.version_id", "r.status='retired' and r.model_version_id=?"},
		"commercialPriceReady":    {"where r.price_version_id=?"},
		"freezeTrialRelease":      {"r.model_version_id=? and r.price_version_id=?"},
		"currentTrialCatalog":     {"where b.operation_id=?"},
	}
	for _, name := range []string{"create_free_quote.go", "editor_submission.go", "quote_catalog.go", "provider_trial.go"} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(serviceLayoutRoot(t), "internal/execution/operation/adapter/postgres", name)
			positions := token.NewFileSet()
			file, err := parser.ParseFile(positions, path, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			for _, decl := range file.Decls {
				var allowed []string
				if fn, ok := decl.(*ast.FuncDecl); ok {
					allowed = frozenReads[fn.Name.Name]
				}
				ast.Inspect(decl, func(node ast.Node) bool {
					literal, ok := node.(*ast.BasicLit)
					if !ok || literal.Kind != token.STRING {
						return true
					}
					text, err := strconv.Unquote(literal.Value)
					if err != nil {
						t.Fatal(err)
					}
					sql := strings.ToLower(strings.ReplaceAll(text, `"`, ""))
					hasSelection := slices.ContainsFunc([]string{"catalog.model_profile", "catalog.model_release", "catalog.capability_default"}, func(token string) bool {
						return strings.Contains(sql, token)
					})
					isFrozenRead := slices.ContainsFunc(allowed, func(fragment string) bool { return strings.Contains(sql, fragment) })
					selectsCurrentVersion := strings.Contains(sql, "current_version_id") ||
						(strings.Contains(sql, "active_release_id") && (name != "provider_trial.go" || !isFrozenRead))
					if selectsCurrentVersion || (hasSelection && !isFrozenRead) {
						t.Errorf("%s: quote model selection belongs to Catalog", positions.Position(literal.Pos()))
					}
					return true
				})
			}
		})
	}
}
