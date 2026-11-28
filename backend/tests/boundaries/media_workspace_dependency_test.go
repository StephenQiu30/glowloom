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

func TestSubjectCatalogueUsesWorkspaceProjectScope(t *testing.T) {
	assertNoTableReference(t, filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres/subject_catalogue.go"), "workspace.project")
}

func TestGeneratedMediaUsesOperationPersistence(t *testing.T) {
	dir := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Media PostgreSQL files: %v", err)
	}
	for _, path := range paths {
		if filepath.Base(path) == "storage_empty_deployment.go" {
			// Empty-deployment bootstrap counts all persisted references by schema.
			assertNoTableReference(t, path, "operation.", "operation.operation")
		} else {
			assertNoTableReference(t, path, "operation.")
		}
	}
}
func TestMediaToolUsesWorkspaceProjectAuthority(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/media/mediatool/adapter/postgres", "workspace.project")
}

func TestPromptUsesOwningReferenceReaders(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/creation/prompt/adapter/postgres", "media.")
	assertNoPackageTableReferences(t, "internal/creation/prompt/adapter/postgres", "bible.")
}

func TestMediaUsesOwnerForDepthCleanup(t *testing.T) {
	dir := filepath.Join(serviceLayoutRoot(t), "internal/media/adapter/postgres")
	paths, err := filepath.Glob(filepath.Join(dir, "*.go"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("locate Media PostgreSQL files: %v", err)
	}
	for _, path := range paths {
		switch filepath.Base(path) {
		case "storage_inventory.go":
			assertNoTableReference(t, path, "mediatool.", "mediatool.depth_object")
		case "storage_empty_deployment.go":
			assertNoTableReference(t, path, "mediatool.", "mediatool.depth_job", "mediatool.export_job", "mediatool.transcription_job")
		default:
			assertNoTableReference(t, path, "mediatool.")
		}
	}
}

func TestCanvasOwnsSavedQuoteSourceSQL(t *testing.T) {
	assertNoPackageTableReferences(t, "internal/execution/operation/adapter/postgres", "canvas.")
	assertNoPackageTableReferences(t, "internal/app/aigateway", "canvas.")
}

func TestOperationWorkflowUsesCatalogAndBilling(t *testing.T) {
	path := filepath.Join(serviceLayoutRoot(t), "internal/execution/operation/adapter/postgres/workflow_load.go")
	assertNoTableReference(t, path, "catalog.")
	assertNoTableReference(t, path, "billing.")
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

func assertNoTableReference(t *testing.T, path, tablePrefix string, allowedLiterals ...string) {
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
		if !slices.Contains(allowedLiterals, value) && strings.Contains(strings.ToLower(strings.ReplaceAll(value, `"`, "")), tablePrefix) {
			t.Errorf("%s: table %q must be accessed through its owning module", positions.Position(literal.Pos()), tablePrefix)
		}
		return true
	})
}
