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
	// These paths may read Operation's frozen bindings and legacy trial
	// receipts. Current eligibility and pricing facts come from their owners.
	ownerFacts := []string{
		"catalog.model_profile", "catalog.model_release", "catalog.capability_default",
		"catalog.route_pool_version", "catalog.route_pool_ready", "catalog.executable_release", "catalog.verified_route_key",
		"catalog.price_rule_version", "catalog.provider_credential", "identity.user",
		"current_version_id", "active_release_id",
	}
	for _, name := range []string{"create_free_quote.go", "create_quote_snapshot.go", "editor_submission.go", "quote_catalog.go", "provider_trial.go", "managed_binding.go"} {
		t.Run(name, func(t *testing.T) {
			forbidden := ownerFacts
			if name == "managed_binding.go" {
				// Dispatch works from persisted pool IDs. Trial admission stays with Identity.
				forbidden = []string{"catalog.route_pool_version", "identity.user"}
			}
			path := filepath.Join(serviceLayoutRoot(t), "internal/execution/operation/adapter/postgres", name)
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
				text, err := strconv.Unquote(literal.Value)
				if err != nil {
					t.Fatal(err)
				}
				normalized := strings.ToLower(strings.ReplaceAll(text, `"`, ""))
				if slices.ContainsFunc(forbidden, func(fact string) bool { return strings.Contains(normalized, fact) }) {
					t.Errorf("%s: Operation must get quote eligibility and trial account facts from their owners", positions.Position(literal.Pos()))
				}
				return true
			})
		})
	}
}
